# 02: Criteria model and parsers

**What to build:** A goal becomes a title plus a list of criteria. The user can give the criteria
in `/goal`, or point `/goal --ticket <path>` at a ticket file, where each `- [ ]` line is a
criterion. Each criterion has a stable id and a kind: `command` (a shell command decides) or
`judgment` (the LLM judge decides). This ticket is pure parsing, with no store and no judge.

**Blocked by:** None (can start immediately)

**Status:** needs-triage

- [ ] A `Criterion` type has `id` (`c1`, `c2`, … in source order), `text`, `kind` and, for `command`, `command`.
- [ ] The inline syntax of `/goal` is decided and documented in `GOAL_USAGE`. It can give judgment criteria and command criteria.
- [ ] `--ticket <path>` reads the file, takes each `- [ ]` line as a criterion, and ignores `- [x]` lines. The goal title is the ticket heading.
- [ ] The marker for a command in a ticket line is decided (for example a trailing `` `npm test` ``) and documented in `docs/agents/issue-tracker.md`.
- [ ] These cases give a clear error and no goal: a ticket path outside the project directory, a missing file, and a file with no `- [ ]` line.
- [ ] The old form `/goal <text>` still works. It gives one judgment criterion with the text.
- [ ] `command.test.ts` covers the inline form, the ticket form, ids, the old form and each error.
- [ ] `npm run check` and the `mono-goal` tests pass.

## Comments
