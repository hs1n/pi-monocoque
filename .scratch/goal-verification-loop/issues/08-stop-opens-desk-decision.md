# 08: A stop opens a desk decision

**What to build:** When a limit stops the loop, the goal does not end with only a notice. Its
workstream becomes `blocked`, and `mono-goal` opens a desk decision that waits for the user. The
user's answer comes back to the owner session and sets the next step of the goal.

**Blocked by:** 03 (Goal store across sessions), 07 (Autonomy limits)

**Status:** needs-triage

- [ ] At a stop, the goal status becomes `blocked`, and its workstream status becomes `blocked`.
- [ ] `mono-goal` opens one decision through `mono-desk-store`. The source is the owner session (`pi:<sessionId>`), and the workstream label is the goal's workstream.
- [ ] The decision text names the goal, the limit that stopped it and the cost used. It also names each failed criterion with its last reason.
- [ ] The decision offers three choices: continue with a new budget, change the criteria, or stop the goal. The recommended choice is not set by `mono-goal`.
- [ ] A second stop of the same goal while its decision is open does not open a second decision.
- [ ] `mono-goal` polls the decision id stored on the goal. After the undo window it marks the decision delivered and acts on the answer. "Continue" resets the counts that stopped the loop and sets the goal to `active`. "Stop" sets it to `cleared`. "Change" tells the agent to change the criteria with `/goal`.
- [ ] If the owner session does not run, the decision stays open. The owner session acts on the answer when it is resumed.
- [ ] A withdrawn or missing decision keeps the goal `blocked` and gives the owner session a notice.
- [ ] If the desk store cannot open the decision, the user gets a notice, and the goal stays `blocked`.
- [ ] Tests cover the decision content, the no-duplicate rule, each answer and the store failure.
- [ ] `npm run check` and `npm test` pass.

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
