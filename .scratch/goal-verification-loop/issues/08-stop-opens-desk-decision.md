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
- [ ] The answer reaches the owner session through the desk watcher. "Continue" resets the counts that stopped the loop and sets the goal to `active`. "Stop" sets it to `cleared`. "Change" tells the agent to change the criteria with `/goal`.
- [ ] If the owner session does not run, the decision stays open. The desk delivers it when the session is resumed, as for other decisions.
- [ ] If the desk store cannot open the decision, the user gets a notice, and the goal stays `blocked`.
- [ ] Tests cover the decision content, the no-duplicate rule, each answer and the store failure.
- [ ] `npm run check` and `npm test` pass.

## Comments
