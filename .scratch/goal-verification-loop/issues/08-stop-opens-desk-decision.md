# 08: A stop opens a desk decision

**What to build:** When a limit stops the loop, the goal does not end with only a notice. Its
workstream becomes `blocked`, and `mono-goal` opens a desk decision that waits for the user. The
user's answer comes back to the owner session and sets the next step of the goal.

**Blocked by:** 03 (Goal store across sessions), 07 (Autonomy limits)

**Status:** done

- [x] At a stop, the goal status becomes `blocked`, and its workstream status becomes `blocked`.
- [x] `mono-goal` opens one decision through `mono-desk-store`. The source is the owner session (`pi:<sessionId>`), and the workstream label is the goal's workstream.
- [x] The decision text names the goal, the limit that stopped it and the cost used. It also names each failed criterion with its last reason.
- [x] The decision offers three choices: continue with a new budget, change the criteria, or stop the goal. The recommended choice is not set by `mono-goal`.
- [x] A second stop of the same goal while its decision is open does not open a second decision.
- [x] `mono-goal` polls the decision id stored on the goal. After the undo window it marks the decision delivered and acts on the answer. "Continue" resets the counts that stopped the loop and sets the goal to `active`. "Stop" sets it to `cleared`. "Change" tells the agent to change the criteria with `/goal`.
- [x] If the owner session does not run, the decision stays open. The owner session acts on the answer when it is resumed.
- [x] A withdrawn or missing decision keeps the goal `blocked` and gives the owner session a notice.
- [x] If the desk store cannot open the decision, the user gets a notice, and the goal stays `blocked`.
- [x] Tests cover the decision content, the no-duplicate rule, each answer and the store failure.
- [x] `npm run check` and `npm test` pass.

## Comments

**Store facts and decisions (2026-12-30, from a scout read of `mono-desk-store` and `mono-desk`).**

- The desk watcher does not see a decision that another package adds to the store. It watches
  only decisions from the desk tool (`packages/mono-desk/watcher.ts:168-170,250`). Thus the
  criterion "the answer reaches the owner session through the desk watcher" does not hold.
- Decision: `mono-goal` stores the decision id on the goal row and polls that one decision with
  its own connection. It honours `isUndoable` (the 10 s undo window). Then it calls
  `markDelivered([id])`, so the desk watcher never sends it a second time. This works when
  `mono-desk` is not loaded.
- No duplicate check exists by workstream and source. The decision id on the goal row is the
  duplicate check.
- The failed criteria and reasons go in `context` (limit 4000). The question is at most 500
  characters, each option at most 200.
- A decision withdrawn by the user: the goal stays `blocked`, and the owner session gets a notice.
- A decision id that no longer exists (pruned): treat it as withdrawn.

**Build notes (2026-12-30, where the build differs from the text above).**

- The desk watcher did pick up a goal's decision after a restart: `loadWatched` loads every open
  or undelivered decision of its source. Now it leaves out the ids that a goal holds
  (`listGoalDecisionIds`), so only `mono-goal` delivers the answer.
- Only a limit stop opens a decision. A block for the user (no judge model, a command that is
  not accepted or that the guard blocks) opens none: a new budget does not fix it.
- "Change" (and a typed answer) sends a `mono-goal-decision` message with `triggerTurn: false`.
  The agent sees it at the next prompt; only the user can run `/goal`.
- "Continue" counts its continuation as the first of the new budget: `continuations` 1 and
  `attempts` 1 per open criterion.
- `/goal resume` keeps an open decision; the next stop uses it. `/goal off`, a replacing goal
  and an achieved goal withdraw it.
- Open: an answer that an agent records with the desk tool acts as the user's. A `/desk`
  question back on a goal's decision reaches no one.

**Outcome.** A limit stop opens one desk decision with `openGoalDecision` (one owner-guarded
transaction). The owner session polls it every 3 s and acts on the answer after the undo window.
`packages/mono-desk/watcher.ts` now skips decision ids that a goal holds, because `loadWatched`
picks up every decision of its own source after a restart. Verified with `npx vitest run
packages/mono-goal packages/mono-desk-store packages/mono-desk`, 3 runs, 426 tests passed each.

Open after this ticket, decided by the main thread (2026-12-30):

- [high] An answer that an agent records with the desk tool acts like the user's answer. Thus an
  agent can give itself a new budget, which defeats the limits. Fix: only an answer by the user
  can continue a goal. An agent-recorded answer gives a notice and the goal stays blocked.
- [low] A `/goal` that replaces a stored goal which this session did not load leaves that goal's
  decision open. Fix: withdraw it in the same step.
- [low] A question back from `/desk` on a goal's decision reaches no session. Document it.

**Review of 7b645b7d (2026-12-30).** Fixes decided and given to the same worker as the items above:

1. [high] After `/goal resume`, the old decision stays open with no poll. A later answer to it can
   apply to a stop the user never saw. Fix: resume withdraws the open decision. Each stop opens a
   fresh one.
2. [medium] The poll races the resume dialog. Fix: stop the poll before the claim, and read the
   row again after the dialog.
3. [medium] The owner session's agent can `revise` the goal's decision with the desk tool, for
   example to keep only "Continue". Fix: the desk tool refuses revise, answer and withdraw for a
   goal-held id. `mono-goal` also checks that the question and options are unchanged before it
   acts.
4. [medium] On a judge failure or a cost stop, the decision can leave out judgment criteria. Fix:
   build the list from the last verdicts.
5. [low] The blocked notice does not name the decision. Fix: name it, and correct the doc.
6. [low] A failed send after "Continue" is silent. Fix: a notice that points to `/goal resume`.
7. [low] Two processes with one session id: document only.
8. [low] `prune` can delete an answered decision that a goal still holds. Fix: skip goal-held ids.

**Outcome of the fixes (2026-12-30).** All items above are fixed. mono-goal acts only on a decision
with `answeredBy: "user"`. An agent answer leaves the old row as a record and opens a new decision.
The desk tool refuses `answer`, `revise` and `withdraw` for a goal-held id. Verified with `npx vitest
run packages/mono-goal packages/mono-desk-store packages/mono-desk`, 3 runs, 448 tests passed each.
