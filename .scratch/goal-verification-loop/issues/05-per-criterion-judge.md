# 05: Per-criterion judge with evidence

**What to build:** The LLM judge gives one verdict for each judgment criterion: `pass`, `fail` or
`unknown`, with a reason. It reads the evidence of the run, not only the final assistant text.
The judge uses a model that differs from the session model.

**Blocked by:** 02 (Criteria model and parsers)

**Status:** needs-triage

- [ ] At the start of a run, `mono-goal` stores `getLeafId()`. The judge reads only the branch entries after that id.
- [ ] If that id is not on the branch (for example, after tree navigation), every judgment criterion is `unknown` for this run. The judge never falls back to the whole branch.
- [ ] The evidence is the tool calls joined to their tool results by `toolCallId`, plus the final assistant text. The judge sees the tool name, the arguments, `isError` and the result text.
- [ ] The evidence has a size limit. When the evidence is cut, the judge prompt says so.
- [ ] A bash result that is cut by the host (`details.truncation`) is marked as cut in the evidence.
- [ ] The judge input stays data: each part is wrapped and escaped, as `judgeGoal` does now.
- [ ] The judge reply is JSON with one entry per criterion id. A missing id, an extra id or an unreadable reply gives `unknown` for the criteria it affects.
- [ ] `~/.config/mono-goal/config.json` has a judge model setting. If it is not set, or it is the session model, every judgment criterion is `unknown`. The user then gets one notice.
- [ ] The judge usage is still recorded with `recordSideCallUsage` (`kind: "goal"`).
- [ ] `judge.test.ts` covers the slice, the missing leaf id, the join, the size limit, the reply parser and the model rule.
- [ ] `npm run check` and `npm test` pass.

## Comments
