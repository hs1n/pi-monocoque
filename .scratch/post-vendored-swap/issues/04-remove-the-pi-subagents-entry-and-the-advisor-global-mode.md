# 04: Remove the unscoped pi-subagents prune entry and the advisor's old-host mode

**What to build:** Two pieces of code that serve installs this fork never had are gone, so a
reader of `rpiv-core` and `rpiv-advisor` sees only paths that can run.

- The `LEGACY_SIBLINGS` entry for the unscoped `pi-subagents` (nicobailon) package. Its own reason
  says it was "superseded ... in rpiv-pi 1.0.0", which is upstream history from before the fork
  point (v2.11). This is not old-host code: a Pi 1.8.0 user can still have the package in
  settings. The case for removal is only that no fork user ever installed it with rpiv-pi.
- The `"global"` side-call mode in `rpiv-advisor`. All peer ranges are now `>=1.8.0` (`93deacfc`),
  and Pi 1.8.0 always gives the facade, so the root-entrypoint path is dead.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] First, find out whether the unscoped `pi-subagents` package registers an `Agent` tool. If it
      does, the prune still blocks a real conflict (the same reason the `@tintinweb` entry stays):
      keep the entry, write the reason in `## Comments`, and skip the next criterion.
- [x] The `pi-subagents` entry is gone from `packages/rpiv-pi/extensions/rpiv-core/siblings.ts`,
      and its cases in `siblings.test.ts` and `prune-legacy-siblings.test.ts` are removed or
      changed. The `@tintinweb/pi-subagents` and `rpiv-btw` entries stay.
- [x] `packages/rpiv-advisor/advisor/sidecall.ts` has no `"global"` mode, the legacy-host branch
      in `advisor/execute.ts` is gone, and `docs/tool-reference.md` no longer describes Pi ≤0.79.x.
- [x] The facade path stays. If a test proves that `"global"` is kept on purpose, keep it and
      write the reason in `## Comments` instead.
- [x] Each change has a CHANGELOG line under `[Unreleased]`.
- [x] `npm run check` passes.

## Comments

Opened 2026-12-14 from the re-check in ticket 01 (rows F7 and C1).

F7 evidence: `siblings.ts:119-126`, `siblings.test.ts:19,65-94`, `prune-legacy-siblings.ts:17`,
`prune-legacy-siblings.test.ts:62`. C1 evidence: `sidecall.ts:43,61`, `execute.ts:109-115`,
`docs/tool-reference.md:134`.

2026-12-14: Done in the working tree. Not committed.

- Agent-tool check: the unscoped `pi-subagents` does not register `Agent`. The repo shows
  `subagent` at 0.17.5 (`packages/rpiv-pi/CHANGELOG.md:1068,1072`). The npm registry has
  0.90.0 (author Nico Bailon). Its tarball registers `subagent`, `subagent_launch`,
  `subagent_supervisor`, `watchdog_diff`, `structured_output` and `contact_supervisor`, and no
  `Agent`. It also registers `child_command`, and a wait tool named `bg_wait` by default.
  Only a user's own `waitTool.name` config can rename that tool. The package code was not run.
  Thus the entry is removed.
- F7: the entry is gone from `siblings.ts`. `siblings.test.ts` now checks that no legacy entry
  matches the unscoped package. `prune-legacy-siblings.test.ts` uses `@tintinweb/pi-subagents`
  as its example, and its mixed-list case keeps `npm:pi-subagents`. The setup-command tests and
  comments use the scoped name too.
- C1: `resolveSideCall` returns the facade's `completeSimple` or `undefined`. `execute.ts` has
  no missing-key guard and no option switch. A host with no facade gets a new error envelope.
  `errNoApiKey` is replaced by `errNoRuntime`. The advisor tests put a runtime facade on the
  mock ctx, because `createMockModelRegistry` has none. No test kept the old mode on purpose.
  `docs/tool-reference.md` and the README troubleshooting table describe Pi 1.8.0 only.
  Pi 1.8.0 has the slot: `ModelRegistry.runtime` in `model-registry.js:7` and
  `ModelRuntime.completeSimple` in `model-runtime.d.ts:106`.
- Stale text is fixed in `.mono/guidance/architecture.md`, `.mono/guidance/test/architecture.md`,
  `.mono/guidance/packages/rpiv-advisor/architecture.md`,
  `.mono/guidance/packages/rpiv-pi/extensions/rpiv-core/details.md`,
  `packages/rpiv-pi/docs/architecture.md` and the comment in `test/setup.ts`.
- CHANGELOG lines are in `[Unreleased]` of `rpiv-pi` and `rpiv-advisor`.
- `npm run check` exits 0. `npx vitest run packages/rpiv-pi packages/rpiv-advisor`: 63 files,
  853 tests pass. `git grep -n '"global"' packages/rpiv-advisor` finds nothing.
