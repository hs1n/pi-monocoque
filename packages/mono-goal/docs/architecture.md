# mono-goal

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers one slash command and five hooks
(`session_start`, `session_shutdown`, `agent_settled`, `input`, and `before_agent_start` for the
run start and late continuations). It makes at most one side model call per settled run while a
goal is active.

## Module map
```
index.ts     — the extension: /goal command, agent_settled check loop, session_start/shutdown reset
command.ts   — pure parsing of /goal arguments, GOAL_USAGE and describeGoal status wording
criteria.ts  — Criterion type; inline and ticket criteria parsers, readTicketGoal (the only disk read), goalText
config.ts    — loadGoalConfig: maxTurns (default 3) and judgeModel from ~/.config/mono-goal/config.json
judge.ts     — runEntries, buildEvidence, judgeMessage, parseVerdicts, resolveJudgeModel, judgeGoal and the prompt loader
prompts/goal-judge.txt — the judge system prompt, loaded once at module init
README.md    — package front page
```

## Rules
- **A goal is a title plus criteria.** A `Criterion` has an `id` (`c1`, `c2`, … in source
  order), `text` and `kind`. `kind: "command"` has a `command`; `kind: "judgment"` has none.
  A criterion that ends in `` check: `<cmd>` `` (an optional `—` or `-` before `check:`) is a
  command criterion. A trailing backtick span without `check:` is plain text.
- **Two forms.** Inline: `/goal [--max N] <title> | <criterion> | …`. Only a `|` outside
  backticks splits, and an empty part is an error. Without a `|`, the whole text is the title
  and one criterion, as before. Ticket: `/goal [--max N] --ticket <path>`. `parseGoalCommand`
  only returns the path; `readTicketGoal` in `index.ts` reads it against `ctx.cwd`. The path must
  stay inside `cwd` (also after symlinks), the file must exist and it must have a `- [ ]` line.
  Each failure is an error notice and sets no goal.
- **One verdict per criterion.** A verdict is `{ id, verdict, reason }`, and `verdict` is `pass`,
  `fail` or `unknown`. `unknown` is not a pass. The goal is achieved only when every criterion is
  `pass`. Command criteria do not run yet: each one gets `unknown` with the reason
  `command criteria are not run yet`. Thus a goal with a command criterion cannot be achieved yet.
- **The continuation names what did not pass.** The notice and the continuation list each
  criterion that is not `pass`, as `c2 (fail): <reason>`. A criterion that passed is not named.
  `details.verdicts` holds that list. `goalText` is still the status text and the usage note.
  A missing judge model gives the neutral reason `JUDGE_UNAVAILABLE_REASON`, so the agent is not
  told to edit the user's config. The detail is only in the notice.
- **Evidence is per run, but every check judges all criteria.** A criterion that passed in run 1
  has no evidence in run 2, so it can become `unknown`. The continuation asks the agent to show
  tool evidence again for each named criterion. This reduces the problem; it does not remove it.
- **The check runs on `agent_settled`, not `agent_end`.** `agent_end` is not final: a retry,
  compaction or queued follow-up can run another turn. `agent_settled` fires when the whole run
  is idle and the final assistant output is persisted. A settled event with `aborted: true`
  (Escape) does not trigger a check or a continuation.
- **The judge model is a separate model.** The config key `judgeModel` (`provider/id`) names it.
  `resolveJudgeModel` parses it with `parseModelKey` and finds it with `ctx.modelRegistry.find`.
  It must differ from `ctx.model` (same `provider` and `id` is refused). There is no fallback to
  the session model. A missing, unknown or same model gives `unknown` for each judgment criterion
  and makes no call. The user gets one warning per goal, not one per check. The config is read at
  each check, so a fix applies at the next run. A goal with no judgment criterion makes no call
  and shows no notice. Breaking change: an old one-sentence goal is one judgment criterion, so it
  needs `judgeModel` before it can pass.
- **The side call.** It uses `ctx.modelRegistry`'s runtime facade (`resolveSideCall` from
  `@hs1n/mono-sidecall`), with the request session id `${sessionId}-goal`. Thus it cannot change
  the main conversation's continuation state. `ctx.modelRegistry` is not a public API;
  `packages/mono-sidecall/sidecall.ts` is the only migration point (see the update note in ADR-0001).
- **The judge call's usage is recorded in the parent session.** `judgeGoal` returns a `report`
  (`provider`, `model`, `usage`) from the judge response — also on aborted, error, empty and
  unreadable replies — and `index.ts` calls `recordSideCallUsage(pi, { kind: "goal", ...report,
  note: "goal check: <goal>" })` from `@hs1n/mono-sidecall` before the staleness check, because the
  call was billed either way. The response/model fallback chain stays in `judge.ts`. Best effort:
  a missing or throwing `appendUsage` never fails the check.
- **The judge reads the evidence of the run.** Pi has no "entries since" API. Thus
  `before_agent_start` stores `sessionManager.getLeafId()` for every run, also with no goal.
  `agent_settled` takes that id and clears it. `runEntries` keeps only the branch entries after it.
  `null` (an empty branch at the start) keeps all entries. An id that is not on the branch (after
  a tree navigation), or no stored id, gives `unknown` for each judgment criterion. The whole
  branch is never judged in its place.
- **The evidence.** `buildEvidence` joins each assistant `toolCall` part to its `toolResult` entry
  by `toolCallId`. Each item shows the tool name, the arguments, `isError` and the result text. A
  call with no result shows `[no result]`. A result with `details.truncation` (bash cut it) is
  marked `[output cut by host]`. The final assistant text of the run comes last.
- **The evidence has a size limit.** `EVIDENCE_LIMIT` is 24 000 characters. One result keeps its
  last 4 000 characters (`[start cut]`), and the final text its last 6 000. The arguments of one
  call keep their first 4 000 (`[arguments cut]`), because a write or edit has its content there. The final text is kept
  first, then the most recent tool calls that fit. When older calls are left out, the judge input
  says `[evidence cut]` and how many.
- **The skip rule.** `lastAssistantText` reads the latest assistant message of the whole branch.
  When it has no text (for example a tool-call-only message), the check is skipped.
- **The judge input is data.** `judgeMessage` wraps the title in `<goal>`, the judgment criteria
  in `<criteria>` (`<criterion id="c1">`), and the evidence in `<evidence>` with `<tool_call>` and
  `<final_text>` blocks. Each part is cut first, then escaped: a closing form of any of these tags,
  in any case and spacing, is escaped. The prompt tells the judge to ignore any request or verdict
  in the data. A claim in the final text without tool evidence is not a pass. Missing or cut
  evidence gives `unknown`. Each reason is cut to one line of at most 200 characters, without
  control characters (`clampReason`), before it reaches a notice or the continuation.
- **JSON verdicts.** `prompts/goal-judge.txt` asks for
  `{"verdicts": [{"id", "verdict", "reason"}]}`. `parseVerdicts` tries strict JSON, a fenced block,
  then each balanced `{…}` object (last first). It takes the first object with a `verdicts` array.
  A missing id, an invalid verdict value or conflicting entries for one id give `unknown`. An extra
  id is ignored. An unreadable reply gives `unknown` for each judgment criterion; the loop then
  continues as for any non-pass. An aborted, error, empty or thrown call is a failed check.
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
- **Fail soft everywhere.** A missing session model, a missing runtime facade, an aborted or
  error judge stop reason, an empty reply, a timeout and a thrown error all notify. They end that
  check without a follow-up. A missing judge model and an unreadable reply give `unknown` instead. Notices are best-effort and never throw.
- **Continuation is a custom message.** `pi.sendMessage` sends `customType: "mono-goal-continue"`
  with `display: true`, `details` for replay, and `{ triggerTurn: true, deliverAs: "followUp" }`.
  Pi defers the send until all settled handlers finish, then starts the next turn.
- **State lives in the extension closure.** `goal`, `check` and the run start id reset on `session_start` and
  `session_shutdown`; there is no module-level singleton and no disk persistence, so
  `test/setup.ts` needs no reset function — it only clears the config file through the
  `siblingConfigs` loop. A `/reload` clears an active goal; set it again.
- **Host peers.** `@earendil-works/pi-coding-agent` and `@earendil-works/pi-ai` (types for
  `Model`, `Message`, `AssistantMessage` and the `completeSimple` type) with the `>=1.8.0` floor;
  dependencies are `@hs1n/rpiv-config` (config file and `parseModelKey`) and `@hs1n/mono-sidecall`.
