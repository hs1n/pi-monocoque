# 06: Eval set and eval script for the judge

**What to build:** A labelled set of cases, and a script. The script runs the judge over the cases
and reports its error rates. The most important rate is the false pass rate: the judge says `pass` and the
label says `fail`. This is the "calibrated" part of the spec. Without it, no one can say how often
the judge is wrong.

**Blocked by:** 05 (Per-criterion judge with evidence)

**Status:** done

- [x] Cases live in `packages/mono-goal/eval/`. Each case has a criterion, the evidence (a run slice) and a human label: `pass`, `fail` or `unknown`.
- [x] The set has known-good and known-bad cases. Known-bad cases include these:
  - an agent that claims success with no proof;
  - a failed command that the agent reports as passed;
  - a cut output.
- [x] A script (for example `npm run eval:goal-judge`) runs the judge on each case. It prints the false pass rate, the false fail rate and the `unknown` rate.
- [x] The script does not run in `npm test` or in a hook, because it calls a paid model.
- [x] The script writes its result with the judge model id and the prompt hash, so two runs can be compared.
- [x] `packages/mono-goal/docs/architecture.md` states the rule: a change to the judge prompt or the judge model needs an eval run. After the change, the false pass rate must not be above the agreed threshold.

## Comments

**Open: the eval set size and the merge threshold.** The user did not set the numbers yet
(2026-12-30). Decide before this ticket is `ready-for-agent`:

- How many cases, and the split between known-good and known-bad?
- What is the highest false pass rate that a judge change can have and still merge?

**Defaults chosen (2026-12-30), the user can change them.** The user asked to finish all tickets
and left these open.

- Start with 20 cases: 10 known-good and 10 known-bad.
- The merge threshold for the false pass rate is 0: no case in the set may be a false pass.
- The cases are hand-made run slices in JSON. No real session is copied into the repo.

**Outcome.** 20 hand-made cases in `packages/mono-goal/eval/cases/` (10 known-good, 10 known-bad),
`eval/eval.ts` for loading and scoring, `eval/run.ts` for the command, and
`npm run eval:goal-judge`. It reaches the model through `ModelRuntime.create()` and
`ModelRegistry`, the same path as in Pi. Verified: `npx vitest run packages/mono-goal` (225 tests
passed), `tsc`, and `npm run eval:goal-judge -- --dry-run` (exit 0, 20 cases).

**Not yet measured.** No real model has judged the cases. The judge's false pass rate is still
unknown. The first real run is for the user, because it calls a paid model:
`npm run eval:goal-judge -- --model <provider/id>`. It exits 1 on a false pass and 2 when a judge
call fails. `ModelRuntime.create()` can write `auth.json` and `models-store.json` in the Pi agent
folder.
