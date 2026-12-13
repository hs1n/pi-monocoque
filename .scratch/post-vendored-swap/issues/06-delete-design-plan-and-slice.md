# 06: Delete design, plan and slice

**What to build:** A user who wants a plan has two planners with a clear line between them:
`blueprint` for multi-slice work with checkpoints and reviews, `quick-plan` for a light plan.
The two-step `design` → `plan` path and the dead `slice` skill are gone, and every place that
routes to them sends the user to a skill that exists and reads the input it is handed.

**Blocked by:** 03: Decide which planners survive (done)

**Status:** ready-for-agent

- [ ] `packages/rpiv-pi/skills/design/` (with `compaction-boundary.test.ts`), `plan/` and `slice/`
      are deleted.
- [ ] `status/SKILL.md`'s next-skill table has no row for the deleted skills, routes `research` and
      `explore` to `blueprint` (or `quick-plan` for small work), and routes `acceptance` to
      `/skill:quick-plan --acceptance`, the only planner that reads it.
- [ ] The plan → implement hand-off (`status/SKILL.md`, `blueprint:503`, `quick-plan`'s next step)
      says what the vendored `implement` does: it takes the plan as the description of the work,
      and it does not tick phases. `validate` still checks the plan.
- [ ] `pipeline-pointer.ts`, its test, `status/_helpers/artifact-index.mjs` and its test, and
      `scripts/file-size-baseline.json` no longer name the deleted skills. The `designs` and
      `slices` buckets either go or become legacy labels, the way `reviews` is.
- [ ] Every other mention in the tree routes to a skill that exists: `git grep -nE
      'skill:(design|plan|slice)\b|/design\b|\bdesign-slice'` outside CHANGELOGs and `.scratch/`
      shows only historical notes. This covers `explore`, `discover`, `revise`,
      `architecture-review`, `_shared/briefs/artifact-code-reviewer.md`, `docs/skills.md`,
      `docs/architecture.md`, `README.md`, `CONTEXT.md`, `docs/adr/0006`, `skills/matt-pocock/README.md`
      and the `.mono/guidance/` files.
- [ ] The skill count in docs moves from 20 to 17.
- [ ] `packages/rpiv-pi/CHANGELOG.md` `[Unreleased]` has one BREAKING entry that names the three
      skills, says what to use instead, and says what is lost (resuming a design across sessions).
- [ ] `npm run check` passes.

## Comments

Opened 2026-12-14 from the decision in ticket 03. Not deleted: `blueprint`, `quick-plan`,
`elaborate`, `acceptance`, all briefs (`blueprint` dispatches `slice-verifier`,
`precedent-locator` and both artifact reviewers), `_shared/slice-overlap.mjs` and
`scripts/check-slice-overlap.mjs`.
