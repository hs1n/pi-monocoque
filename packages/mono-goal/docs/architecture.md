# mono-goal

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers one slash command and three lifecycle hooks
(`session_start`, `session_shutdown`, `agent_settled`), and makes one side model call per
settled run while a goal is active.

## Module map
```
index.ts     — the extension: /goal command, agent_settled check loop, session_start/shutdown reset
command.ts   — pure parsing of /goal arguments, GOAL_USAGE and describeGoal status wording
config.ts    — loadGoalConfig: maxTurns from ~/.config/mono-goal/config.json (default 3)
judge.ts     — lastAssistantText, parseVerdict, judgeGoal and the judge prompt loader
sidecall.ts  — resolveSideCall: the host ModelRuntime's bound completeSimple, or undefined
prompts/goal-judge.txt — the judge system prompt, loaded once at module init
README.md    — package front page
```

## Rules
- **The check runs on `agent_settled`, not `agent_end`.** `agent_end` is not final: a retry,
  compaction or queued follow-up can run another turn. `agent_settled` fires when the whole run
  is idle and the final assistant output is persisted. A settled event with `aborted: true`
  (Escape) does not trigger a check or a continuation.
- **The judge model is the session model.** No separate model config: the side call uses
  `ctx.model` and `ctx.modelRegistry`'s runtime facade (`resolveSideCall`), with the request
  session id `${sessionId}-goal` so it cannot change the main conversation's continuation state.
  `ctx.modelRegistry` is not a public API; `sidecall.ts` is the only migration point. Its copy of
  `resolveSideCall` mirrors `rpiv-advisor/advisor/sidecall.ts`; the two stay separate because
  siblings never import each other and the shared surface is about ten lines (see the update
  note in ADR-0001).
- **The judge call's usage is recorded in the parent session.** `judgeGoal` returns a `report`
  (`provider`, `model`, `usage`) from the judge response — also on aborted, error, empty and
  unreadable replies — and `index.ts` calls `pi.appendUsage({ kind: "goal", ...report, note:
  "goal check: <goal>" })` before the staleness check, because the call was billed either way.
  Best effort: a missing or throwing `appendUsage` never fails the check.
- **Only the final assistant text is judged.** `lastAssistantText` walks `sessionManager.getBranch()`
  from the end to the latest assistant message and reads its text parts. An empty text (for
  example a tool-call-only message) skips the check.
- **JSON verdict.** `prompts/goal-judge.txt` asks for `{"achieved": boolean, "reason": string}`;
  `parseVerdict` accepts strict JSON, a fenced block, an embedded object or a leading yes/no. An
  unreadable reply is a failed check.
- **Continuation budget.** `GoalSnapshot.continuations` counts automatic continuations sent for
  the current goal; `/goal <text>` resets it. When `continuations >= maxTurns` the goal becomes
  `exhausted` and the loop stops. `--max N` overrides `maxTurns` for one goal; otherwise
  `loadGoalConfig().maxTurns` (default 3) is used.
- **One check at a time; stale results are dropped and cancelled.** The in-flight `check`
  handle keeps overlapping `agent_settled` handlers from starting two checks. A check runs with
  its own `AbortController`; `/goal <text>`, `/goal off`, `session_start` and `session_shutdown`
  abort it and clear the handle. After the await, a handle mismatch or a goal that was cleared
  or replaced (`goal !== current`) gets no action.
- **Fail soft everywhere.** Missing model, missing runtime facade, aborted/error judge stop
  reason, empty reply, unreadable JSON and thrown errors all notify and end that check without
  sending a follow-up. Notices are best-effort and never throw.
- **Continuation is a custom message.** `pi.sendMessage` sends `customType: "mono-goal-continue"`
  with `display: true`, `details` for replay, and `{ triggerTurn: true, deliverAs: "followUp" }`.
  Pi defers the send until all settled handlers finish, then starts the next turn.
- **State lives in the extension closure.** `goal` and `check` reset on `session_start` and
  `session_shutdown`; there is no module-level singleton and no disk persistence, so
  `test/setup.ts` needs no reset function — it only clears the config file through the
  `siblingConfigs` loop. A `/reload` clears an active goal; set it again.
- **Host peers.** `@earendil-works/pi-coding-agent` and `@earendil-works/pi-ai` (types for
  `Model`, `Message`, `AssistantMessage` and the `completeSimple` type) with the `>=1.8.0` floor;
  `@hs1n/rpiv-config` is the one dependency.
