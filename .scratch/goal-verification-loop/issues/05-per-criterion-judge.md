# 05: Per-criterion judge with evidence

**What to build:** The LLM judge gives one verdict for each judgment criterion: `pass`, `fail` or
`unknown`, with a reason. It reads the evidence of the run, not only the final assistant text.
The judge uses a model that differs from the session model.

**Blocked by:** 02 (Criteria model and parsers)

**Status:** done

- [x] At the start of a run, `mono-goal` stores `getLeafId()`. The judge reads only the branch entries after that id.
- [x] If that id is not on the branch (for example, after tree navigation), every judgment criterion is `unknown` for this run. The judge never falls back to the whole branch.
- [x] The evidence is the tool calls joined to their tool results by `toolCallId`, plus the final assistant text. The judge sees the tool name, the arguments, `isError` and the result text.
- [x] The evidence has a size limit. When the evidence is cut, the judge prompt says so.
- [x] A bash result that is cut by the host (`details.truncation`) is marked as cut in the evidence.
- [x] The judge input stays data: each part is wrapped and escaped, as `judgeGoal` does now.
- [x] The judge reply is JSON with one entry per criterion id. A missing id, an extra id or an unreadable reply gives `unknown` for the criteria it affects.
- [x] `~/.config/mono-goal/config.json` has a judge model setting. If it is not set, or it is the session model, every judgment criterion is `unknown`. The user then gets one notice.
- [x] The judge usage is still recorded with `recordSideCallUsage` (`kind: "goal"`).
- [x] `judge.test.ts` covers the slice, the missing leaf id, the join, the size limit, the reply parser and the model rule.
- [x] `npm run check` and `npm test` pass.

## Comments

**Outcome.** Implemented in `packages/mono-goal/judge.ts`, `index.ts`, `config.ts` and
`prompts/goal-judge.txt`. The run start is recorded in `before_agent_start`, because
`agent_start` fires again inside one run. Evidence cap: 24 000 characters, newest items first.
Verified with `npx vitest run packages/mono-goal` (72 tests passed) and `tsc` (no output).

Two gaps found during the work. Both are fixed in a follow-up change, not here:

- A criterion the agent cannot fix (no judge model, a command criterion before ticket 04) still
  uses up `maxTurns`.
- Evidence covers one run, but each check judges every criterion. A criterion that passed in an
  earlier run has no evidence now, so it turns `unknown`. A goal with many criteria may then never
  be achieved.
