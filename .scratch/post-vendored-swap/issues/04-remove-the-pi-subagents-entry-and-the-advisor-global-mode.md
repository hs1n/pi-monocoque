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

**Status:** ready-for-agent

- [ ] First, find out whether the unscoped `pi-subagents` package registers an `Agent` tool. If it
      does, the prune still blocks a real conflict (the same reason the `@tintinweb` entry stays):
      keep the entry, write the reason in `## Comments`, and skip the next criterion.
- [ ] The `pi-subagents` entry is gone from `packages/rpiv-pi/extensions/rpiv-core/siblings.ts`,
      and its cases in `siblings.test.ts` and `prune-legacy-siblings.test.ts` are removed or
      changed. The `@tintinweb/pi-subagents` and `rpiv-btw` entries stay.
- [ ] `packages/rpiv-advisor/advisor/sidecall.ts` has no `"global"` mode, the legacy-host branch
      in `advisor/execute.ts` is gone, and `docs/tool-reference.md` no longer describes Pi ≤0.79.x.
- [ ] The facade path stays. If a test proves that `"global"` is kept on purpose, keep it and
      write the reason in `## Comments` instead.
- [ ] Each change has a CHANGELOG line under `[Unreleased]`.
- [ ] `npm run check` passes.

## Comments

Opened 2026-12-14 from the re-check in ticket 01 (rows F7 and C1).

F7 evidence: `siblings.ts:119-126`, `siblings.test.ts:19,65-94`, `prune-legacy-siblings.ts:17`,
`prune-legacy-siblings.test.ts:62`. C1 evidence: `sidecall.ts:43,61`, `execute.ts:109-115`,
`docs/tool-reference.md:134`.
