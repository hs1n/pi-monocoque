# 07: Autonomy limits

**What to build:** After each settled run, `mono-goal` checks all criteria again, not only the
failed ones. The continuation names only the failed criteria. The loop stops when one limit
occurs. The limits are attempts per criterion, no progress, total continuations, regression and
cost.

**Blocked by:** 03 (Goal store across sessions), 04 (Command criteria), 05 (Per-criterion judge with evidence)

**Status:** done

- [x] Each check runs every criterion. The verdicts go into the verdict history in the store.
- [x] The continuation message names each failed or `unknown` criterion by id, with its reason. It does not name the criteria that passed.
- [x] **Attempts per criterion:** a criterion that failed after N continuations that named it stops the loop. Default N = 2.
- [x] **No progress:** the set of failed criteria did not get smaller for N runs. Default N = 2.
- [x] **Total continuations:** `maxTurns` stays, default 3. `--max N` still overrides it for one goal.
- [x] **Regression:** a criterion that passed before and now fails stops the loop.
- [x] **Cost:** the cost used is the sum over `getEntries()` of four sources: assistant `usage`, `usage` entries, `toolResult.usage`, and the `usage` of `compaction` and `branch_summary` entries. Only entries newer than the last check of this goal are added. `details.usage` and `details.cost` are not added.
- [x] The cost used is stored with the goal, so it survives a new session.
- [x] Each limit can be set in `~/.config/mono-goal/config.json` and for one goal in `/goal`.
- [x] When all criteria pass, the goal is `achieved` and the loop stops.
- [x] The defused late continuation rule (the `generation` counter) still works with the new state.
- [x] Tests cover each limit and the cost sum without double counting. They also cover the stop order when two limits occur at the same check.
- [x] `npm run check` and `npm test` pass.

## Comments

**Open: the cost limit default.** The user did not decide this yet (2026-12-30). Decide before
this ticket is `ready-for-agent`:

- Must the user set a cost limit for each goal, or does a missing value mean "no cost limit"?

**Default chosen (2026-12-30), the user can change it.** The user asked to finish all tickets and
left this open. A missing cost limit means "no cost limit". `/goal` then says so in its notice
("no cost limit set"), so the user sees it each time. The setting is `maxCostUsd` in
`~/.config/mono-goal/config.json`, and `--max-cost <usd>` sets it for one goal.

**State at the start of this ticket.** Ticket 05 added the re-check of all criteria, the
continuation that names only failed criteria, regression reports and `stopForUser`. Ticket 03
added `cost_used` and `saveCheck`. This ticket adds the limit counters and the cost sum.
A limit stop goes through `stopForUser`, so ticket 08 can turn every stop into a desk decision.

**Outcome.** Migration 17 adds the limits and counters to `goals`. `packages/mono-goal/cost.ts`
sums the cost over `getEntries()`. Every limit stop, `maxTurns` too, goes through `stopForUser`;
no code writes `exhausted` now. Verified with `npx vitest run packages/mono-goal
packages/mono-desk-store packages/mono-desk` (404 tests passed) and `tsc`.

- The main thread found one test that failed 2 times in 5 runs. It read the goal rows by list
  order, and two rows can change order. It now finds each row by workstream: 0 failures in 10 runs.
- With the defaults (2 attempts, 2 stale runs), a criterion that keeps failing stops at check 3.
  `maxTurns` 3 is then rarely the limit that stops a goal.
- `/goal resume` does not reset the counters. A new budget comes from the desk decision (ticket 08).
- Tests are missing for two paths: a check with no judge leaves the stale count unchanged, and a
  check with no judge stops on cost.

**Review of 0fb99c02 (2026-12-30).** No critical or high finding. The reviewer found no path where
continuations keep going with no limit reached. Follow-up fixes, decided, to do after ticket 08:

1. [medium] `/goal resume` in a new session drops the cost spent since the old owner's last check.
   The new session cannot read the old session's entries, so this cannot be counted. Document it
   as a limit of the design in the README and `docs/architecture.md`.
2. [medium] pass → `unknown` → fail is not reported as a regression. Fix: compare with the last
   `pass` or `fail` verdict, not with the last verdict.
3. [low] A defused continuation still counts toward "no progress". Keep it (it errs on the safe
   side) and document it.
4. [low] The revive check after a defused continuation uses an old `failing` set when the judge was
   skipped. Fix: use the failing set of the latest check.
5. [low] `/goal resume` reads the row before the acceptance dialog, so a check that ends during the
   dialog can roll the counters back. Fix: read the row again after the dialog.
6. [low] An invalid `maxCostUsd` in the config silently means no limit. Fix: a warning notice that
   names the bad value.
7. Missing tests: a judge-skipped check leaves the stale count unchanged; a judge-skipped check
   stops on cost; regression wins over cost and attempts at one check; a regression stop on the
   judge-failure path; resume after a limit stop.

**Outcome of the review fixes.** Items 1-7 are fixed in the same change as the ticket 08 review fixes.
