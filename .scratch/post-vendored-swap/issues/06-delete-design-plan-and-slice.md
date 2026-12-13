# 06: Delete design, plan and slice

**What to build:** A user who wants a plan has two planners with a clear line between them:
`blueprint` for multi-slice work with checkpoints and reviews, `quick-plan` for a light plan.
The two-step `design` → `plan` path and the dead `slice` skill are gone, and every place that
routes to them sends the user to a skill that exists and reads the input it is handed.

**Blocked by:** 03: Decide which planners survive (done)

**Status:** done

- [x] `packages/rpiv-pi/skills/design/` (with `compaction-boundary.test.ts`), `plan/` and `slice/`
      are deleted.
- [x] `status/SKILL.md`'s next-skill table has no row for the deleted skills, routes `research` and
      `explore` to `blueprint` (or `quick-plan` for small work), and routes `acceptance` to
      `/skill:quick-plan --acceptance`, the only planner that reads it.
- [x] The plan → implement hand-off (`status/SKILL.md`, `blueprint:503`, `quick-plan`'s next step)
      says what the vendored `implement` does: it takes the plan as the description of the work,
      and it does not tick phases. `validate` still checks the plan.
- [x] `pipeline-pointer.ts`, its test, `status/_helpers/artifact-index.mjs` and its test, and
      `scripts/file-size-baseline.json` no longer name the deleted skills. The `designs` and
      `slices` buckets either go or become legacy labels, the way `reviews` is.
- [x] Every other mention in the tree routes to a skill that exists: `git grep -nE
      'skill:(design|plan|slice)\b|/design\b|\bdesign-slice'` outside CHANGELOGs and `.scratch/`
      shows only historical notes. This covers `explore`, `discover`, `revise`,
      `architecture-review`, `_shared/briefs/artifact-code-reviewer.md`, `docs/skills.md`,
      `docs/architecture.md`, `README.md`, `CONTEXT.md`, `docs/adr/0006`, `skills/matt-pocock/README.md`
      and the `.mono/guidance/` files.
- [x] The skill count in docs moves from 20 to 17.
- [x] `packages/rpiv-pi/CHANGELOG.md` `[Unreleased]` has one BREAKING entry that names the three
      skills, says what to use instead, and says what is lost (resuming a design across sessions).
- [x] `npm run check` passes.

## Comments

Opened 2026-12-14 from the decision in ticket 03. Not deleted: `blueprint`, `quick-plan`,
`elaborate`, `acceptance`, all briefs (`blueprint` dispatches `slice-verifier`,
`precedent-locator` and both artifact reviewers), `_shared/slice-overlap.mjs` and
`scripts/check-slice-overlap.mjs`.

2026-12-14: done in the working tree, not committed. The three skill directories are deleted
(4 files). 33 files changed, this ticket included. Outcome against each criterion:

- `status` routes `research` and `explore` to `blueprint` (or `quick-plan` for small work).
  `acceptance`
  routes to `/skill:quick-plan --research <path> --goal <path> --acceptance <path>`, the full flag
  form that `quick-plan` reads. The plan stage label is now `blueprint/quick-plan`.
- The hand-off in `status`, `blueprint`, `revise` and a new last line in `quick-plan` says that
  `implement` takes the plan as the description of the work and does not tick phases, and that
  `validate` checks the plan.
- Bucket choice: `designs` and `slices` are dropped from `STAGE_BY_BUCKET`, not kept as legacy
  labels. Old files there show as stage `unknown`, which the `unknown` row of `status` already
  handles, and the next-skill table needs no row for a deleted skill. `docs/skills.md` and the
  `artifacts-locator` brief call the two buckets legacy.
- The pipeline index now names `quick-plan` as a stage, next to `blueprint`. It was
  "workflow-internal (never suggest)" before.
- Test fixtures that used `plan` or `design` as a bundled skill name now use `blueprint`
  (`session-hooks.test.ts` needed it; the other two are for consistency).
- Kept as historical: `docs/adr/0006` line 81 ("23 → 20") and the 49-skill total there; the ADR
  bullets on research and plan consumers get a short note that `design`, `plan` and `slice` were
  removed later. `FORK_NOTICE.md:38` ("design tree") is about `grilling`, not the skill. The cover
  image alt text in the rpiv-pi README describes the picture, so it stays.
  `scripts/check-slice-overlap.mjs` stays: it reads `plans/` (keyword "Phase"), which `blueprint`
  still writes, and `designs/` (keyword "Slice"), which only legacy files fill now.
- Checks: ticket grep has no output; `npm test` 148 files and 2793 tests pass; `npm run check`
  exits 0; `check:skill-names` shows "27 vendored, 17 package"; `check:file-sizes` passes with no
  limit raised.
