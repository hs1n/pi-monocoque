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

**Host facts and decisions (2026-12-30, from a scout read; Pi 1.12.0 only).**

- **Block rules.** Use `checkToolCall("bash", { command }, ctx.cwd, options)` from the
  `@hs1n/mono-guard-rules` library. It returns `{ ok: true }` or `{ ok: false, reason }`; there is
  no "ask". The rules apply always, also when `mono-bash-guard` has `enabled: false`, because a
  goal runs commands with no person at the keyboard.
- **Guard config.** `loadBashGuardConfig` lives in the `mono-bash-guard` extension. Move its pure
  parser into `mono-guard-rules`, as `parseEditGuardLimits` was moved for `mono-subagent`. Each
  consumer then reads `~/.config/mono-bash-guard/config.json` itself and passes
  `{ allowBranchPush, protectedBranches }`.
- **Runner.** Use `createLocalBashOperations().exec(command, cwd, { onData, signal, timeout })`
  from `@earendil-works/pi-coding-agent`. It uses the user's shell and kills the process tree.
  `timeout` is in seconds. Keep the output tail with `truncateTail`. `pi.exec` is not used: it
  runs with no shell and kills only the direct child.
- **Timeout.** Default 120 s, setting `commandTimeoutSec`. It uses its own timer, not the 60 s
  judge timer.
- **Escape.** After a run ends, Escape does not reach an extension's child process.
  `mono-goal` keeps its own `AbortController` and listens with `ctx.ui.onTerminalInput` and
  `matchesKey` from `@earendil-works/pi-tui` (a host-provided peer, `>=1.8.0`). Precedent:
  `packages/rpiv-ask-user-question/ask-user-question.ts:188-202`.
- **Acceptance.** Use `ctx.ui.select` with `blockedKind: "permission"`, as
  `packages/mono-subagent/approvals.ts:166-182` does. Without a TUI, a command that is not yet
  accepted is `unknown` with `needsUser`. The accepted text is stored in the `accepted_commands`
  column of the goal (added in migration 16 by ticket 03).
- **Order.** Command criteria run before the early returns in the check (no assistant text, no
  session model, no runtime facade). Those returns skip only the judge.
- **Verdict.** `CriterionVerdict` gets `exitCode` and `outputTail`. The reason stays short
  (`exit 1`). The tail goes to the continuation and the desk decision, with its own size limit.
