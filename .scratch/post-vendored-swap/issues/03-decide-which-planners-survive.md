# 03: Decide which planners survive

**What to build:** One documented answer to "which skill do I use to plan?", covering `design`,
`blueprint`, `plan` and `quick-plan`, plus the `slice` / `elaborate` / `acceptance` helpers around
them. Today four skills produce a plan or a design, nothing states when to pick which, and the
overlap decision has never been analysed — the subtraction list says so in its own words.

The deliverable is an analysis with a recommendation, and the recommendation is the maintainer's
to accept; this ticket does not delete anything.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Each of the four planners is described by what it consumes, what it writes, how many
      subagents it dispatches, and whether it is model-invocable, taken from the bodies rather
      than from the READMEs.
- [x] The analysis names the pairs that actually overlap and the pairs that only look alike, with
      the sentence in each body that draws the line.
- [x] It accounts for the post-swap pipeline: the vendored `research` writes no fixed section
      schema and no `status:` frontmatter, the vendored `implement` reads no plan and flips no
      checkbox, and `.mono/artifacts/reviews/` has no writer.
- [x] It covers the helpers: `slice` (writes `.mono/artifacts/slices/`, which nothing reads now
      that `design-slice` is gone), `elaborate` (one phase of an existing plan, stitched back by
      `_shared/stitch-elaborations.mjs`) and `acceptance` (consumed by `validate --acceptance`),
      stating which die with their planner.
- [x] The recommendation is one of: keep all four with a routing table, merge some into one
      skill, or delete some — with the cost of each stated in files and in capability.
- [x] `status/SKILL.md`'s next-skill table and `pipeline-pointer.ts` are named as the places that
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

### Analysis at `6d6f0c2d` (2026-12-14)

Facts come from the `SKILL.md` bodies under `packages/rpiv-pi/skills/`, not the READMEs. All seven
skills below set `disable-model-invocation: true` (line 6, or 7 in `elaborate`), so none is
model-invocable: each runs only when the user types it.

**The four planners**

| Skill | Consumes | Writes | Subagents | Lines |
| --- | --- | --- | --- | --- |
| `design` | research or solutions artifact; `--resume <design>` | `designs/`, status in-progress → ready, no review (`:382`, `:466`) | 3–5 in step 2, optional analyzer rescans, `slice-verifier` per slice | 479 |
| `blueprint` | research or solutions artifact, or free text (`:25`, `:66`) | `plans/`, in-progress → in-review → ready | 1–4 in step 2, a pattern-finder per new slice shape, `slice-verifier` per phase with `slice-overlap.mjs`, then two artifact reviewers | 575 |
| `plan` | a design artifact only — "There is no standalone path" (`:64`) | `plans/`, in-progress → in-review → ready | exactly 2: the two artifact reviewers (`:223-232`) | 427 |
| `quick-plan` | `--research --goal [--acceptance]`, a research path, research in context, or free text | `plans/`, written once as `ready`, plus an `acceptance:` map with `--acceptance` (`:139`) | 0–1 pattern-finder | 154 |

**Which pairs overlap**

- **`design` + `plan` and `blueprint` overlap.** `plan` maps design slices 1:1 to phases (`plan:72`),
  and calls itself "blueprint-equivalent" twice (`plan:92`, `plan:210`). The two artifact reviewers
  that `blueprint` runs in its step 8 are exactly what `plan` adds to `design`. The one thing
  `design` does that `blueprint` does not: it stops after each slice and resumes in a fresh session
  (`design:465`, `--resume`), where `blueprint` runs all slices in one session (`blueprint:329`).
  The line in the bodies: `design:3` "Prefer design … when the focus is architecture and
  decomposition rather than phased execution steps", and `blueprint:3` "Prefer blueprint over plan
  when mid-flight micro-checkpoints matter".
- **`quick-plan` only looks like the others.** It drops "multi-slice decomposition,
  skeleton-then-fill, the per-slice `slice-verifier` loop, the dual post-finalization review"
  (`quick-plan:154`), and it is the only planner that reads an `acceptance` artifact.
- `design` vs `quick-plan`: neither body names the other. No line is drawn, and none is needed,
  because their inputs and cost differ by an order of magnitude.

**The post-swap pipeline.** All four claims in the criteria hold:

- vendored `research` has no section headings and no `status:` (`grep -nE '^#{1,3} |status:'
  skills/matt-pocock/research/SKILL.md` → no output);
- vendored `implement` names no plan and no checkbox (`grep -niE 'plan|checkbox' …` → no output;
  its body: "Implement the work described by the user in the spec or tickets.");
- nothing writes `.mono/artifacts/reviews/` (the only hits are legacy notes, an example path, and
  `revise:309` as an input);
- nothing reads `.mono/artifacts/slices/` (`git grep 'artifacts/slices'` → only `slice/SKILL.md`).

So a plan now has producers (`blueprint`, `plan`, `quick-plan`) and readers (`validate`, `revise`,
`elaborate`), but `implement` does not walk it phase by phase. `/skill:implement <plan path>`
still works as a pointer the user hands over, but no phase gets ticked.

**The helpers**

- `slice`: needs research, writes `slices/`, which nothing reads. Its description says it "Feeds a
  per-slice design fanout" (`slice:3`): that fanout was `design-slice`, deleted in `d530a7e2`.
  Dead now, whatever planner survives.
- `elaborate`: reads one phase of any plan from the three producers, writes `elaborations/`, and
  `_shared/stitch-elaborations.mjs` (`node stitch-elaborations.mjs <plan-path>`) folds them back.
  No skill dispatches either one; the user runs both by hand. It lives while any plan producer lives.
- `acceptance`: read by `quick-plan --acceptance` and `validate --acceptance` (step 10,
  `validate:120`). `design`, `blueprint` and `plan` never read it. It dies only with `quick-plan`.
- `scripts/check-slice-overlap.mjs` and `_shared/slice-overlap.mjs` (row D5 of ticket 01): only
  `blueprint` uses them. They live or die with `blueprint`.
- Briefs: `slice-verifier` and `precedent-locator` die only if both `design` and `blueprint` go;
  `artifact-code-reviewer` and `artifact-coverage-reviewer` die only if both `plan` and `blueprint` go.

**Routes and their cost**

1. *Keep all four, add a routing table.* Cost: 0 files deleted; ~1,635 lines of planner bodies
   stay, and two paths to the same plan stay.
2. *Delete `design` and `plan`; keep `blueprint` and `quick-plan`.* (**Recommended.**) Removes 906
   lines of `SKILL.md` and `design/compaction-boundary.test.ts`; no brief or helper is orphaned,
   because `blueprint` still dispatches all four briefs. Lost capability: resuming a long design
   slice by slice across sessions. `discover`, `explore` and `status` must route to `blueprint`.
3. *Merge `design`'s resume into `blueprint`, then delete `design` and `plan`.* Same deletions as 2,
   keeps the capability, but adds a resume mode to the largest body (575 lines).
4. *Delete `blueprint`, keep `design` + `plan` + `quick-plan`.* Removes 575 lines and
   `slice-overlap.mjs` with `check-slice-overlap.mjs`, but leaves the two-step path and the
   no-standalone `plan`.

On every route, also delete `slice` (dead, see above).

**Places that must change on every route**

- `status/SKILL.md:68-73`: the next-skill table. Three rows are wrong today, on any route: `:70`
  sends `slice` to `design`, which does not read slices; `:72` sends `acceptance` to `plan` or
  `blueprint`, which ignore it (only `quick-plan` reads it); `:73` sends a plan to
  `/skill:implement <plan path>`, as do `plan:324` and `blueprint:503`, though the vendored body
  does not walk phases.
- `extensions/rpiv-core/pipeline-pointer.ts:40-45` and its sync test.
- `status/_helpers/artifact-index.mjs:33-37` and `artifact-index.test.ts:61`.
- For route 2 or 3, also: `explore:354`, `discover:3,194`, `revise:78`, `architecture-review`,
  `docs/skills.md`, `docs/architecture.md:95`, `README.md:53`, `CONTEXT.md:88-90`,
  `docs/adr/0006:44-46`, `scripts/file-size-baseline.json`.

The recommendation is the maintainer's to accept. The route, once chosen, gets its own ticket.
The larger question stays out of scope: whether the plan format should change now that
`implement` does not read it.

**Decision (2026-12-14, maintainer): route 2.** Delete `design`, `plan` and `slice`; keep
`blueprint`, `quick-plan`, `elaborate` and `acceptance`. Ticket 06 carries it out.
