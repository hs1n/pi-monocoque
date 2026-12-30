# 09: Polish after the final review

**What to build:** The fixes, refactors and doc corrections from the review of the whole feature
at `e282fd3d`. The review found no critical or high finding. The ADR-0018 boundary holds. The
work is in three parts, done one after the other.

**Blocked by:** 06 (Eval set and eval script for the judge)

**Status:** done

### Part A: behavior

- [x] A failed save no longer splits memory from the store. One `activate(goal, patch)` serves
      revive, resume and "Continue": it saves first, then changes memory, then closes the
      decision. On a failed save, memory stays `blocked` and the user gets a notice.
- [x] `judgeModel` and `stopOnRegression` are stored on the goal when it is set (migration 18).
      A config change during a goal has no effect on it. `/goal` takes `--no-stop-on-regression`.
- [x] The blocked text names `<workstream>` in `/goal resume <workstream>`. While a decision
      waits, it says to answer the decision with `/desk` instead.
- [x] "Stop the goal" and `/goal off` set a blocked goal's workstream to `done`.
- [x] A pure `limits.ts` holds `evaluateStops(goal, verdicts, options)` and the revive rule, with
      table tests for the stop order and each threshold.

### Part B: structure (no behavior change)

- [x] `decision.ts` holds the desk decision logic and its poll timer, behind one small interface.
- [x] `continuation.ts` owns the generation rule, the queue and the one `sendMessage` payload.
- [x] `index.ts` keeps only the wiring of hooks and commands. Every test passes with no change
      to its expectations.

### Part C: docs and tests

- [x] The spec "as built" text says: the criteria are a snapshot taken at `/goal`, and an edited
      ticket has no effect until the goal is set again. The README says the same.
- [x] The spec no longer says that a block for the user opens a desk decision.
- [x] `docs/architecture.md` no longer says that every limit stop repeats after resume.
- [x] The `mono-goal` CHANGELOG `[Unreleased]` is one true description: one section of each
      kind, no fixes of behavior that was never released, and `<final_text>` where it names tags.
- [x] The README follows `docs/readme-standard.md`: 5 to 7 one-sentence bullets in "What you
      get", 3 to 5 settings. The details move to `packages/mono-goal/docs/`.
- [x] Long notice tests match the stable parts, and read a decision id from the row.
- [x] New tests: a failed save during revive, resume and "Continue"; resume after a regression
      stop; a config change during a goal.

## Comments

The findings are from a reviewer read of `e282fd3d`. Direction for each is in the line above.

**Part A done.** `activate(goal, patch)` saves first. Migration 18 stores `judge_model` and
`stop_on_regression`. A NULL `judge_model` is filled from the config once, at load or resume,
never at a check. `limits.ts` has `evaluateStops` and `canRevive`, with 31 table tests. Verified
with `npx vitest run packages/mono-goal packages/mono-desk-store packages/mono-desk`, 3 runs, 502
tests passed each.

**Part B done.** `index.ts` went from 1945 to 796 lines. New modules: `check.ts` (the check),
`decision.ts` (the desk decision and its poll), `continuation.ts` (generation, queue, one
payload) and `goal.ts` (shared types). `git diff --stat -- '*.test.ts'` is empty: no existing
test changed. Verified with 3 runs, 520 tests passed each (18 new unit tests).

**Part C done.** The spec has "As built" notes. The criteria are a snapshot taken at `/goal`. A
block for the user opens no desk decision. One goal loads per session. The open questions have
answers. `docs/architecture.md` says which limit stops come back after a resume. The `mono-goal`
CHANGELOG `[Unreleased]` is one `### Added` section, because no version of `mono-goal` was
released: the package is not in tag `v4.0.0`. The README follows `docs/readme-standard.md`. The
details moved to the new `docs/usage.md` and `docs/configuration.md`. The stop notice tests match
the stable parts and read the decision id from the store row. One new test covers a resume after a
regression stop. The tests of a failed save and of a config change came with Part A. Verified with
`npx vitest run packages/mono-goal packages/mono-desk-store packages/mono-desk`, 3 runs.

**Outcome:** all three parts are done. The review findings are fixed, and the docs match the code.
