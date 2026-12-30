# 02: Criteria model and parsers

**What to build:** A goal becomes a title plus a list of criteria. The user can give the criteria
in `/goal`, or point `/goal --ticket <path>` at a ticket file, where each `- [ ]` line is a
criterion. Each criterion has a stable id and a kind: `command` (a shell command decides) or
`judgment` (the LLM judge decides). This ticket is pure parsing, with no store and no judge.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A `Criterion` type has `id` (`c1`, `c2`, … in source order), `text`, `kind` and, for `command`, `command`.
- [x] The inline syntax of `/goal` is decided and documented in `GOAL_USAGE`. It can give judgment criteria and command criteria.
- [x] `--ticket <path>` reads the file, takes each `- [ ]` line as a criterion, and ignores `- [x]` lines. The goal title is the ticket heading.
- [x] The marker for a command in a ticket line is decided (for example a trailing `` `npm test` ``) and documented in `docs/agents/issue-tracker.md`.
- [x] These cases give a clear error and no goal: a ticket path outside the project directory, a missing file, and a file with no `- [ ]` line.
- [x] The old form `/goal <text>` still works. It gives one judgment criterion with the text.
- [x] `command.test.ts` covers the inline form, the ticket form, ids, the old form and each error.
- [x] `npm run check` and the `mono-goal` tests pass.

## Comments

**Outcome.** Implemented in `packages/mono-goal/criteria.ts` and `command.ts`. The command marker is
``check: `<cmd>` `` at the end of a criterion, in both forms. Inline criteria split on `|` outside
backticks. Verified with `npx vitest run packages/mono-goal` (4 files, 55 tests passed) and
`npx tsc --noEmit -p tsconfig.base.json` (no output).

Choices made during the work:

- An indented line after a `- [ ]` line joins that criterion's text.
- Indented `- [ ]` items and `- [ ]` lines in code fences are not criteria.
- A ticket with no heading uses its path as the title.
- A symlink in the project that points outside it is rejected.
