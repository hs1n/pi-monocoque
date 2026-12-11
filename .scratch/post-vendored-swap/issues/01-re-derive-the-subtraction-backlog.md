# 01: Re-derive the subtraction backlog against the current tree

**What to build:** The subtraction list at `.mono/artifacts/research/2026-12-11_subtraction-candidates.md`
stops being read as a live backlog, because most of it is already done. A reader who wants to
pick up "the next removal" finds a list where every item is marked done, still true, or stale,
with the evidence for each verdict — instead of spending a round verifying nine items to find
that six of them were finished days ago.

The artifact is a local file under `.mono/artifacts/`, which is ignored. The durable output is
this ticket's `## Comments`: the verdict per item, with the command that proves it.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Every row of the candidate table is re-checked against the tree, not against the document's
      own text, and carries one of: `done` with the commit or the absent path that proves it,
      `live` with the file that still needs the change, or `stale` with what the document got
      wrong.
- [ ] The verdicts land in `## Comments` of this ticket, one line per row, so they survive the
      session and the ignored artifact directory.
- [ ] Any item found `live` gets its own ticket, or a line saying why it does not deserve one.
- [ ] The re-check covers at least S1, S2, F1, D1, D2, D3, D4, D5, D6, D7 and the three
      "needs a user decision" entries, so the finished rows stop being re-proposed.

## Comments

Opened 2026-12-12, after the skill swap in `38b0c4ea` made me re-read this list and get two
verdicts wrong from the document alone:

- **S1 is done.** The seven fanout skills (`amend`, `design-slice`, `design-review`, `synthesize`,
  `grade`, `remediate`, `lens-grade`) are not in `packages/rpiv-pi/skills/`, and
  `pipeline-pointer.ts` no longer carries the "dispatched by lanes" line the row cites.
- **D6 is not live.** I proposed it as the next task and it does not exist:
  `packages/mono-subagent/pi-compat.ts` is at the path `docs/adr/0002` cites, and every remaining
  `/wf` or `SubagentWorkflow` mention is a deliberate historical note — the ADR whose subject is
  the removal (`0005`), the registry comment in `siblings.ts:138` that explains why an entry
  stays, and the header comment in `index.ts:9`. `scripts/check-unused-deps.mjs:18-19` names
  `rpiv-workflow` inside the same kind of rationale comment.
- **D1, D2, D4, F1 are done**: `packages/test-utils/contract.ts` and `manifest.ts` are gone, no
  `ship-manifest.test.ts` remains, `scripts/fork-rename-scope.mjs` is gone, and nothing references
  a `.rpiv/briefs` fallback.
- **D3 is mostly done**: 7 cover images remain, against 22 in the table.

The two rows that are certainly still live are D5 (`scripts/check-slice-overlap.mjs` exists and
nothing runs it) and D7 (`docs/subagents.md` is 160 lines and `packages/mono-subagent/README.md`
is 305, covering the same briefs and models sections).
