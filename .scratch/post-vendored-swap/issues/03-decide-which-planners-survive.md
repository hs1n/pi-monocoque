# 03: Decide which planners survive

**What to build:** One documented answer to "which skill do I use to plan?", covering `design`,
`blueprint`, `plan` and `quick-plan`, plus the `slice` / `elaborate` / `acceptance` helpers around
them. Today four skills produce a plan or a design, nothing states when to pick which, and the
overlap decision has never been analysed — the subtraction list says so in its own words.

The deliverable is an analysis with a recommendation, and the recommendation is the maintainer's
to accept; this ticket does not delete anything.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Each of the four planners is described by what it consumes, what it writes, how many
      subagents it dispatches, and whether it is model-invocable, taken from the bodies rather
      than from the READMEs.
- [ ] The analysis names the pairs that actually overlap and the pairs that only look alike, with
      the sentence in each body that draws the line.
- [ ] It accounts for the post-swap pipeline: the vendored `research` writes no fixed section
      schema and no `status:` frontmatter, the vendored `implement` reads no plan and flips no
      checkbox, and `.mono/artifacts/reviews/` has no writer.
- [ ] It covers the helpers: `slice` (writes `.mono/artifacts/slices/`, which nothing reads now
      that `design-slice` is gone), `elaborate` (one phase of an existing plan, stitched back by
      `_shared/stitch-elaborations.mjs`) and `acceptance` (consumed by `validate --acceptance`),
      stating which die with their planner.
- [ ] The recommendation is one of: keep all four with a routing table, merge some into one
      skill, or delete some — with the cost of each stated in files and in capability.
- [ ] `status/SKILL.md`'s next-skill table and `pipeline-pointer.ts` are named as the places that
      must change, whichever route is taken.

## Comments

Opened 2026-12-12. `.mono/artifacts/research/2026-12-11_subtraction-candidates.md` lists this as
open work and says it has "no analysis of it", which is still true.

The swap sharpened the question: `plan`, `blueprint` and `quick-plan` still write the
`#### Automated Verification:` phases that `validate` executes and `revise` rewrites, while the
executor (`implement`) no longer reads a plan at all. So the plan format now has producers and
readers but no consumer that walks it phase by phase. `slice` is worse off: it still demands a
research artifact, still writes `.mono/artifacts/slices/`, and nothing reads that directory now
that `design-slice` is deleted — the only remaining trace is the bucket label in
`status/_helpers/artifact-index.mjs`.

Related and deliberately not in scope here: whether the plan format itself should change. That is
the larger question this analysis may surface, not one this ticket decides.
