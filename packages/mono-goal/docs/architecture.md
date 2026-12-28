# mono-goal

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers one slash command and five hooks
(`session_start`, `session_shutdown`, `agent_settled`, and `input` and `before_agent_start` for
late continuations), and makes one side model call per
settled run while a goal is active.

## Module map
```
index.ts     — the extension: /goal command, agent_settled check loop, session_start/shutdown reset
command.ts   — pure parsing of /goal arguments, GOAL_USAGE and describeGoal status wording
config.ts    — loadGoalConfig: maxTurns from ~/.config/mono-goal/config.json (default 3)
judge.ts     — lastAssistantText, parseVerdict, judgeGoal and the judge prompt loader (via @hs1n/mono-sidecall)
prompts/goal-judge.txt — the judge system prompt, loaded once at module init
README.md    — package front page
```

## Rules
- **The check runs on `agent_settled`, not `agent_end`.** `agent_end` is not final: a retry,
  compaction or queued follow-up can run another turn. `agent_settled` fires when the whole run
  is idle and the final assistant output is persisted. A settled event with `aborted: true`
  (Escape) does not trigger a check or a continuation.
- **The judge model is the session model.** No separate model config: the side call uses
  `ctx.model` and `ctx.modelRegistry`'s runtime facade (`resolveSideCall` from `@hs1n/mono-sidecall`),
  with the request session id `${sessionId}-goal` so it cannot change the main conversation's
  continuation state. `ctx.modelRegistry` is not a public API; `packages/mono-sidecall/sidecall.ts`
  is the only migration point (see the update note in ADR-0001).
- **The judge call's usage is recorded in the parent session.** `judgeGoal` returns a `report`
  (`provider`, `model`, `usage`) from the judge response — also on aborted, error, empty and
  unreadable replies — and `index.ts` calls `recordSideCallUsage(pi, { kind: "goal", ...report,
  note: "goal check: <goal>" })` from `@hs1n/mono-sidecall` before the staleness check, because the
  call was billed either way. The response/model fallback chain stays in `judge.ts`. Best effort:
  a missing or throwing `appendUsage` never fails the check.
- **Only the final assistant text is judged.** `lastAssistantText` walks `sessionManager.getBranch()`
  from the end to the latest assistant message and reads its text parts. An empty text (for
  example a tool-call-only message) skips the check.
- **The judged output is data.** `judgeGoal` sends the goal inside `<goal>` and the output inside
  `<assistant_output>` (a closing tag in the output is escaped), and the prompt tells the judge to
  ignore any request or verdict written in the output. The verdict's `reason` is cut to one line of
  at most 200 characters, without control characters (`clampReason`), before it reaches a notice
  or the continuation prompt.
- **JSON verdict.** `prompts/goal-judge.txt` asks for `{"achieved": boolean, "reason": string}`;
  `parseVerdict` accepts strict JSON, a fenced block, then any balanced `{…}` object in the reply
  (last first, so prose or thinking around it does not matter), then a yes/no that is the whole
  reply or is followed by punctuation (`No — tests are missing`, but not `No issues found…`). An
  unreadable reply is a failed check. The judged output's closing tag is escaped in any case and
  spacing, so echoed text cannot close the data block.
- **Continuation budget.** `GoalSnapshot.continuations` counts automatic continuations sent for
  the current goal; `/goal <text>` resets it. When `continuations >= maxTurns` the goal becomes
  `exhausted` and the loop stops. `--max N` overrides `maxTurns` for one goal; otherwise
  `loadGoalConfig().maxTurns` (default 3) is used.
- **One check at a time; stale results are dropped and cancelled.** The in-flight `check`
  handle keeps overlapping `agent_settled` handlers from starting two checks. A check runs with
  its own `AbortController`; `/goal <text>`, `/goal off` (or `clear`/`none`), `session_start` and `session_shutdown`
  abort it and clear the handle. A judge call that has not answered after `JUDGE_TIMEOUT_MS`
  (60 s) is aborted too: Pi defers every prompt and command, `/goal off` included, while
  `agent_settled` handlers run, so a hung provider would otherwise stall the session. After the
  await, a handle mismatch or a goal that was cleared or replaced (`goal !== current`) gets no
  action. Because of that deferral, `/goal` typed during a check runs only after it, and the
  mismatch path mainly serves `session_start` / `session_shutdown`.
- **A late continuation is defused.** A continuation sent from `agent_settled` is itself deferred
  until input the user gave during the check has run, so it can arrive after the goal was
  achieved, cleared or replaced. Each continuation carries the `generation` it was sent in; the
  counter goes up when a goal is set, cleared or achieved, when a check starts and when the user
  gives input (an `input` event whose source is not `extension`: another extension's
  `sendUserMessage()` does not count). A `mono-goal-continue` message whose generation is no
  longer current gets a note, added in `before_agent_start`, telling the agent not to act on it.
  Pi adds that note after the stale text rather than in its place, and offers no way to cancel the
  run, so it still costs one short turn. A defused continuation gives its count back when its goal
  is still the current one (an exhausted goal becomes active again): it never pushed the agent on,
  so it must not use up `maxTurns`.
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
  dependencies are `@hs1n/rpiv-config` and `@hs1n/mono-sidecall`.
