# 04: Command criteria

**What to build:** `mono-goal` runs each command criterion itself after a settled run and reads
its exit code. Exit code 0 is a pass. No model is used. The user accepts each command before it
runs the first time.

**Blocked by:** 02 (Criteria model and parsers), 03 (Goal store across sessions)

**Status:** needs-triage

- [ ] `/goal` shows every command and asks the user to accept them before the first check. A ticket file alone does not give that permission.
- [ ] The accepted command text is stored with the goal. A changed command (for example, the ticket file changed) needs a new acceptance. Until then the criterion is `unknown`.
- [ ] Without an interactive UI, a command that is not yet accepted is `unknown`. It never runs.
- [ ] Each command runs in the project directory with a timeout. A timeout is `fail`, not `pass`.
- [ ] The command uses the same block rules as `mono-bash-guard`, through a library function. `mono-goal` does not import the `mono-bash-guard` extension (ADR-0001).
- [ ] The verdict keeps the exit code and the tail of the output for the continuation and the desk decision.
- [ ] Escape during a command stops it and gives no verdict.
- [ ] Tests cover pass, fail, timeout, a blocked command, a changed command and a missing acceptance.
- [ ] `npm run check` and `npm test` pass.

## Comments
