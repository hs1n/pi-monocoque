# 07: Autonomy limits

**What to build:** After each settled run, `mono-goal` checks all criteria again, not only the
failed ones. The continuation names only the failed criteria. The loop stops when one limit
occurs. The limits are attempts per criterion, no progress, total continuations, regression and
cost.

**Blocked by:** 03 (Goal store across sessions), 04 (Command criteria), 05 (Per-criterion judge with evidence)

**Status:** needs-triage

- [ ] Each check runs every criterion. The verdicts go into the verdict history in the store.
- [ ] The continuation message names each failed or `unknown` criterion by id, with its reason. It does not name the criteria that passed.
- [ ] **Attempts per criterion:** a criterion that failed after N continuations that named it stops the loop. Default N = 2.
- [ ] **No progress:** the set of failed criteria did not get smaller for N runs. Default N = 2.
- [ ] **Total continuations:** `maxTurns` stays, default 3. `--max N` still overrides it for one goal.
- [ ] **Regression:** a criterion that passed before and now fails stops the loop.
- [ ] **Cost:** the cost used is the sum over `getEntries()` of four sources: assistant `usage`, `usage` entries, `toolResult.usage`, and the `usage` of `compaction` and `branch_summary` entries. Only entries newer than the last check of this goal are added. `details.usage` and `details.cost` are not added.
- [ ] The cost used is stored with the goal, so it survives a new session.
- [ ] Each limit can be set in `~/.config/mono-goal/config.json` and for one goal in `/goal`.
- [ ] When all criteria pass, the goal is `achieved` and the loop stops.
- [ ] The defused late continuation rule (the `generation` counter) still works with the new state.
- [ ] Tests cover each limit and the cost sum without double counting. They also cover the stop order when two limits occur at the same check.
- [ ] `npm run check` and `npm test` pass.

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
