# 03: Goal store across sessions

**What to build:** The goal state survives `/reload`, a resume and a new session. It is stored in
`mono-desk-store`, attached to a desk workstream, in the shape that ticket 01 decides. The
session that owns a goal continues it with no action. Another session takes it only with
`/goal resume <workstream>`.

**Blocked by:** 01 (ADR), 02 (Criteria model and parsers)

**Status:** done

- [x] `mono-desk-store` has a schema migration for the goal data: criteria, verdict history per criterion, attempt counts, cost used, status (`active`, `blocked`, `achieved`, `cleared`) and `ownerSession`.
- [x] `ownerSession` is its own field. The workstream `owner` and `source` fields are not used to find the owner.
- [x] `/goal` creates or updates the workstream and writes the goal with `ownerSession` set to the current session id.
- [x] At `session_start`, `mono-goal` loads the `active` goals whose `ownerSession` is the current session id. A resumed session thus continues its goal.
- [x] `/goal resume <workstream>` writes the current session id to `ownerSession`. The old owner stops its checks at its next check.
- [x] Only the owner session runs checks and sends continuations.
- [x] `mono-goal/package.json` declares `@hs1n/mono-desk-store`. `check:unused-deps` passes.
- [x] `/goal off` sets the status to `cleared` and keeps the record.
- [x] Store tests cover the migration, the owner rule, resume, and a database newer than the code.
- [x] `packages/mono-goal/docs/architecture.md` replaces the rule "State lives in the extension closure".
- [x] `npm run check` and `npm test` pass.

## Comments

**Store facts and decisions (2026-12-30, from a scout read of `mono-desk-store`).**

- The goal tables are migration 16: append to `MIGRATIONS` in `packages/mono-desk-store/store.ts`.
  The rewind tests in `store.test.ts:338-378` use fixed offsets (`version - 2`, `version - 3`).
  Update them so that they still test the steps they meant to test.
- `db` is private and there is no transaction helper. The goal methods live in `DeskStore` and are
  exported from `index.ts`.
- `mono-goal` opens its own connection with `openDesk()`. It does not use the `getDesk()`
  singleton of `mono-desk`. `test/setup.ts` needs a reset hook for that connection.
- The owner key is `ctx.sessionManager.getSessionId()`. `mono-goal` builds `pi:<id>` itself,
  because `sourceFor` lives in `mono-desk`.
- Workstream writes from `mono-goal` pass no `source`. A `source` re-queues the user's earlier
  edits and clears questions. Write `status` only; write `next` only when the workstream is new.
- `prune()` must also delete goals that are `achieved` or `cleared` and older than 30 days, with
  their verdicts.

**Outcome.** Migration 16 adds `goals` and `goal_verdicts` to `mono-desk-store`, with
`accepted_commands` for ticket 04. A partial unique index allows one open goal per workstream.
`mono-goal` opens its own connection (`packages/mono-goal/store.ts`). Verified with `npx vitest run
packages/mono-goal packages/mono-desk-store packages/mono-desk` (327 tests passed), `tsc`,
`check:unused-deps` and `check:host-provided-deps`.

Choices made during the work:

- `ownerSession` is the raw session id, not `pi:<id>`.
- Only judge verdicts are saved in the history. Ticket 04 must also save command verdicts.
- `resume` takes the rest of the line, so a goal title cannot start with the word "resume".
- `package-lock.json` does not list the new `@hs1n/mono-desk-store` dependency of `mono-goal`. The
  lock file already had unrelated changes, so it is not part of this change.

**Review of d93c44be: follow-up fixes (decided 2026-12-30, to do after ticket 04).**

1. [high] `createGoal` clears an open goal that another session owns. Fix: refuse when the open
   goal has another owner. The error names the workstream and points to `/goal resume` or
   `--workstream`. The default workstream name gets the project folder name as a prefix
   (`<project>/<slug>`), so two repos do not collide.
2. [medium] A `/goal` that the store rejects (for example `--max` above 1000) can bring the old
   goal back after a reload. Fix: the command parser uses the same limits as the store. If
   `createGoal` still fails, the old goal stays as it was and the user gets a notice.
3. [medium] Verdicts and the goal update are saved in two transactions, and only the update checks
   the owner. Fix: one store method `saveCheck(goalId, owner, verdicts, patch)` in one
   transaction, with an owner guard. It returns `false` when the owner changed; then no
   continuation is sent.
4. [medium] A failed write of `achieved` or `cleared` leaves the row open, so a reload brings it
   back. Fix: write the status apart from the verdicts. A failed write gives a notice that says
   the stored goal is still open.
5. [low] An `exhausted` goal is not loaded, and `/goal off` does not clear its row. Fix:
   `/goal off` clears the row by workstream. `prune` also removes `exhausted` goals after 30 days.
6. [low] Only the newest owned goal is loaded. Fix: when a session owns more than one open goal,
   load the newest and list the others in one notice.
7. [low] `/goal resume` claims a row before it checks that the criteria can be read. Fix: check
   first.
8. [low] `/goal resume` clears the session's own open goal with no word about it. Fix: the notice
   says which goal was cleared.
9. [low] `stillOwned` returns `true` on a read error. Fix: fail closed. The check is skipped with a
   notice, and no continuation is sent.

**Outcome of the follow-up fixes.** All 9 are fixed. Verified with `npx vitest run packages/mono-goal
packages/mono-desk-store packages/mono-desk` (370 tests passed) and `tsc`. New: `saveCheck`
(one owner-guarded transaction), `GoalOwnedError`, `LIMITS.maxTurns`. The default workstream name
is now `<project>/<slug>`, where `<project>` is a slug of the folder name.
