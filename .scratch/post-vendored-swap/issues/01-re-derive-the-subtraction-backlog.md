# 01: Re-derive the subtraction backlog against the current tree

**What to build:** The subtraction list at `.mono/artifacts/research/2026-12-11_subtraction-candidates.md`
stops being read as a live backlog, because most of it is already done. A reader who wants to
pick up "the next removal" finds a list where every item is marked done, still true, or stale,
with the evidence for each verdict — instead of spending a round verifying nine items to find
that six of them were finished days ago.

The artifact is a local file under `.mono/artifacts/`, which is ignored. The durable output is
this ticket's `## Comments`: the verdict per item, with the command that proves it.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Every row of the candidate table is re-checked against the tree, not against the document's
      own text, and carries one of: `done` with the commit or the absent path that proves it,
      `live` with the file that still needs the change, or `stale` with what the document got
      wrong.
- [x] The verdicts land in `## Comments` of this ticket, one line per row, so they survive the
      session and the ignored artifact directory.
- [x] Any item found `live` gets its own ticket, or a line saying why it does not deserve one.
- [x] The re-check covers at least S1, S2, F1, D1, D2, D3, D4, D5, D6, D7 and the three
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

### Re-check at `6d6f0c2d` (2026-12-14)

Each row was checked against the tree, not the document. Verdict, then the proof.

- **S1** `done`: `d530a7e2` deletes the seven fanout skills; `ls -d` on each directory → no such file.
- **S2** `live`: `elaborate`, `slice`, `quick-plan`, `acceptance` and `_shared/stitch-elaborations.mjs`
  (with its test) exist; `pipeline-pointer.ts:43-45` still names them. Ticket 03 owns this row.
- **F1** `done`: `8c2474ef`; `briefs.ts` and `brief-dirs.ts` hold no `.rpiv` path. Only "ignores
  `.rpiv/briefs`" tests and `docs/subagents.md:64` mention it.
- **D1** `done`: `e4bfb3ce`; `git grep -lw` on the six symbols → only `packages/test-utils/CHANGELOG.md`.
- **D2** `done`: `c261b04d`; `git grep -l '"publishConfig"\|"files":' -- '*package.json'` → no output;
  `git ls-files | grep ship-manifest` → no output.
- **D3** `done`: `3b132eff` deletes 22 files. The 7 `docs/cover.png` that remain are on the
  document's own keep list (README `<img>` links); the eighth went with `rpiv-btw`. My "mostly
  done" above was wrong.
- **D4** `done`: `3b132eff`; `ls scripts/fork-rename-scope.mjs` → no such file.
- **D5** `live`: `scripts/check-slice-overlap.mjs` exists; `grep -rn slice-overlap package.json .husky .github`
  → no output. No own ticket: the script proves `_shared/slice-overlap.mjs`, which `blueprint`
  uses, so it lives or dies with `blueprint`. Ticket 03 decides that.
- **D6** `done`: `a57de5af`; `docs/adr/0002` line 6 names `packages/mono-subagent/pi-compat.ts`;
  `git grep SubagentWorkflow -- ':!*CHANGELOG*' ':!.scratch'` → no output.
- **D7** `live`: `packages/rpiv-pi/docs/subagents.md` 160 lines, `packages/mono-subagent/README.md`
  305 lines; both have Briefs, Models, Transcripts and Worker safety sections. Ticket 05.
- **F2–F6** `done`: all in `1e43c539` (drop the old rpiv name fallbacks). `command-aliases.ts`
  deleted; `legacyConfigName` gone from `rpiv-config/config.ts`; `guidance.ts:8` and
  `artifact-index.mjs:85` say the `.rpiv/` paths are not read; `--rpiv-debug` and
  `RPIV_BASH_TIMEOUT_MS` are not read; `agents-migration.ts` has no `rpiv-managed`.
- **F7** `live`: the unscoped `pi-subagents` entry is still in `LEGACY_SIBLINGS`
  (`rpiv-core/siblings.ts:119-126`). Ticket 04.
- **C1** `done` except one leftover: `93deacfc` sets the `>=1.8.0` floor and removes the
  `modelRegistry` branch; `e6c65ee9` removes the sidecall root fallback; `btw.ts` went with
  `b50b648d`. Left: the `"global"` mode in `rpiv-advisor/advisor/sidecall.ts:43,61`, the legacy-host
  comment at `advisor/execute.ts:109-115`, and `docs/tool-reference.md:134` (still describes
  ≤0.79.x). Ticket 04.

Needs a user decision:

- **U1** `done`: `b50b648d` deletes `rpiv-btw`; `b25663e2` folds `rpiv-side-call` into `rpiv-advisor`.
- **U2** `live`: `rpiv-pi` has 20 skills (was 30) and 143 tracked files (was 165). Nobody has
  decided on the pipeline as a whole. Ticket 03 decides the planner half; no other ticket,
  because the rest is the maintainer's call with no work defined yet.
- **U3** `done`: `1e43c539` drops F2–F6 together at 4.0.0, as the row advised.
- **U4** `live`, no ticket: both guards still run in `.husky/pre-commit`; the baseline changed 3
  more times since `26ce2a16`. A keep-or-drop taste call with no defect behind it.
- **U5** `live`, no ticket: `scripts/sync-versions.js` is 143 lines; the `^3.1.0` ranges are now on
  `rpiv-config` (7 packages) and `mono-subagent` (rpiv-pi). Ticket 02 uses the script, so dropping it
  waits until after 4.0.0.
- **U6** `live`, no ticket: 10 CHANGELOGs, 4,138 lines. They are the change record (FORK_NOTICE),
  and ticket 02 dates them.
- **U7** `live`, no ticket: `docs/readme-standard.md` is 165 lines. The document's citation
  `docs/upstream/README.md:8` was wrong: the links are at lines 105 and 123, and they are still
  broken (`ls docs/upstream/docs` → no such directory). No ticket: `docs/upstream/README.md` is the
  frozen upstream record (`FORK_NOTICE.md:85`), and its own header note says its relative links
  are broken. So `readme-standard.md` has no live link in, and keeping it is the maintainer's call.
- **U8** `done`: `b62e7938` marks both tickets and the spec `done`. The folder stays: closed
  tickets are the record, and `docs/agents/issue-tracker.md` cites `.scratch/local-ticket-format/issues/02`.
- **U9** `live`, no ticket: `handoff` vs `create-handoff`/`resume-handoff` and `to-spec`/`to-tickets`
  vs `plan`/`blueprint` all still exist. `38b0c4ea` settled only `research`, `implement` and
  `code-review`. Ticket 03 covers `plan`/`blueprint`; the handoff pair is a taste call.

Outcome: 15 of the 26 rows are `done`, and C1 is done except one leftover. The live work is S2
and D5 (ticket 03), F7 and the C1 leftover (ticket 04), and D7 (ticket 05). U2, U4–U7 and U9 stay with the maintainer.
