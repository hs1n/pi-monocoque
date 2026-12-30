# 04: Command criteria

**What to build:** `mono-goal` runs each command criterion itself after a settled run and reads
its exit code. Exit code 0 is a pass. No model is used. The user accepts each command before it
runs the first time.

**Blocked by:** 02 (Criteria model and parsers), 03 (Goal store across sessions)

**Status:** done

- [x] `/goal` shows every command and asks the user to accept them before the first check. A ticket file alone does not give that permission.
- [x] The accepted command text is stored with the goal. A changed command (for example, the ticket file changed) needs a new acceptance. Until then the criterion is `unknown`.
- [x] Without an interactive UI, a command that is not yet accepted is `unknown`. It never runs.
- [x] Each command runs in the project directory with a timeout. A timeout is `fail`, not `pass`.
- [x] The command uses the same block rules as `mono-bash-guard`, through a library function. `mono-goal` does not import the `mono-bash-guard` extension (ADR-0001).
- [x] The verdict keeps the exit code and the tail of the output for the continuation and the desk decision.
- [x] Escape during a command stops it and gives no verdict.
- [x] Tests cover pass, fail, timeout, a blocked command, a changed command and a missing acceptance.
- [x] `npm run check` and `npm test` pass.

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

**Outcome.** `packages/mono-goal/commands.ts` runs command criteria in order, before the judge.
The bash guard config parser moved to `mono-guard-rules/bash-guard-config.ts`. Verified with
`npx vitest run packages/mono-goal packages/mono-guard-rules packages/mono-bash-guard
packages/mono-desk-store` (685 tests passed), `tsc`, `check:unused-deps` and
`check:host-provided-deps`.

Choices made during the work:

- A guard block is `unknown` with `needsUser` and reason `blocked by guard: <reason>`.
- A command the user accepts at `/goal resume` makes a blocked goal active again.
- The 60 s judge timer starts just before the judge call, so a long command does not trip it.
- Escape listens only while commands run.
- `exitCode` and `outputTail` reach the continuation. The desk decision gets them in ticket 08.
- `mono-goal/package.json` adds `@hs1n/mono-guard-rules` and the peer `@earendil-works/pi-tui`.
  `package-lock.json` does not list them yet.

**Review of b477bc65: follow-up fixes (decided 2026-12-30).**

1. [high] An acceptance is not tied to a folder. A command accepted in repo A runs in repo B
   after `/goal resume`. Fix: `accepted_commands` holds `{ "cwd": <path>, "commands": {…} }`.
   A different cwd, or the old shape, means "not accepted": ask again. No new migration.
2. [medium] The dialog can show text that differs from what runs. Fix: escape every `\p{Cf}`
   character (bidi and zero-width marks) and unusual spaces, as C0 and C1 are escaped now.
3. [medium] The runner ignores the user's `shellPath` and `commandPrefix`. Fix: pass them if an
   extension can read them. If it cannot, document the difference in the README.
4. [medium] A long command check holds every prompt with no sign of it. Fix: a status line
   while commands run: the criterion id, the command and "Esc cancels".
5. [medium] A judge failure hides a command regression. Fix: report a command regression in the
   notice on the judge failure path too.
6. [low] `desk.db` is trusted. Document that a writer of `desk.db` can change accepted commands.
7. [low] A guard block replaces a stored `pass`. Fix: mark a guard block `synthetic`, so it is not
   saved and a later fail still counts as a regression. Change the test that asserts the old way.
8. [low] `/goal resume` leaves a blocked goal blocked unless a new command was accepted. Fix:
   resume sets a blocked goal to `active`. The next check blocks it again if the cause remains.

**Outcome of the follow-up fixes.** All 8 are fixed. Acceptance is bound to the real path of the
folder. The shell settings come from `pi.getSettings()` (`shellPath`, `shellCommandPrefix`). The
guard and the dialog see the command without the prefix. Verified with `npx vitest run
packages/mono-goal packages/mono-desk-store packages/mono-desk packages/mono-guard-rules
packages/mono-bash-guard` (873 tests passed) and `tsc`.
