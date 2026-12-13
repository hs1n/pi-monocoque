# 02: Cut the 4.0.0 release

**What to build:** The repository stops carrying breaking changes that no version names. The
`[Unreleased]` sections describe what 4.0.0 changes, all ten packages sit at 4.0.0 in lockstep,
`v4.0.0` is tagged, and the release notes are written from the commits rather than from the
draft that predates them.

**Blocked by:** 04: Remove the unscoped pi-subagents prune entry and the advisor's old-host mode;
05: Merge the two subagent docs; 06: Delete design, plan and slice

**Status:** done

- [x] The release notes are re-derived from `[Unreleased]` in every package and from
      `git log v3.1.0..HEAD`, not copied from
      `.mono/artifacts/research/2026-12-11_release-4.0.0-notes.md`, which predates several
      breaking entries.
- [x] The notes state, at minimum: the Pi `>=1.8.0` floor; subagents moving to the in-repo
      `@hs1n/mono-subagent` with two profiles and named briefs; the `rpiv-btw` removal;
      `research`, `implement` and `code-review` becoming the vendored upstream bodies with what
      each stops writing; and the brief count moving 15 → 12.
- [x] `npm run versions:sync` moves all ten packages to 4.0.0 in lockstep and
      `npm run versions:check` passes.
- [x] Each `[Unreleased]` heading becomes a dated `[4.0.0]` heading, with nothing left behind
      under `[Unreleased]`.
- [x] `git tag v4.0.0` exists on the release commit, and the tag matches what a clone installs.

## Comments

Opened 2026-12-12. State at `e7fed336`: root `package.json` and all ten packages are at `3.1.0`,
and `git tag` lists only `v3.1.0` and `upstream-last-sync`, while `[Unreleased]` in
`packages/rpiv-pi/CHANGELOG.md` already carries several BREAKING entries.

The stale-draft warning is not mine: `.mono/artifacts/research/2026-12-11_session-handover.md`
says the draft is older than the part-2 commits and names three items to add before releasing.

This ticket is `ready-for-human` rather than `ready-for-agent` because the version number and the
tag are the maintainer's call, and because a release that a clone installs immediately is not a
change to hand to an AFK agent unsupervised.

2026-12-14: the maintainer chose to cut 4.0.0 after 04, 05 and 06, so their breaking changes ship
in 4.0.0 and not in 5.0.0.

2026-12-14: released. The notes are in the release commit message and the `v4.0.0` tag
annotation, as for 3.1.0. They were written from the ten `[Unreleased]` sections and from
`git log v3.1.0..HEAD`, which now also holds tickets 04, 05 and 06. They name the Pi `>=1.8.0`
floor, `@hs1n/mono-subagent` with two profiles and named briefs, the `rpiv-btw` removal, the
vendored `research`, `implement` and `code-review` and what each stops writing, the brief count
15 → 12, the `design`/`plan`/`slice` deletion and the dropped `rpiv` names.
`npm run versions:check` → "All 10 packages in lockstep at 4.0.0, every intra-monorepo range
^4.0.0." Each changelog has an empty `[Unreleased]` above `## [4.0.0] - 2026-12-14`, the same
shape as the 3.1.0 release. `npm test` → 148 files, 2793 tests passed.
