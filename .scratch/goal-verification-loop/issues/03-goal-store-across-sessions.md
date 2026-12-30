# 03: Goal store across sessions

**What to build:** The goal state survives `/reload`, a resume and a new session. It is stored in
`mono-desk-store`, attached to a desk workstream, in the shape that ticket 01 decides. The
session that owns a goal continues it with no action. Another session takes it only with
`/goal resume <workstream>`.

**Blocked by:** 01 (ADR), 02 (Criteria model and parsers)

**Status:** needs-triage

- [ ] `mono-desk-store` has a schema migration for the goal data: criteria, verdict history per criterion, attempt counts, cost used, status (`active`, `blocked`, `achieved`, `cleared`) and `ownerSession`.
- [ ] `ownerSession` is its own field. The workstream `owner` and `source` fields are not used to find the owner.
- [ ] `/goal` creates or updates the workstream and writes the goal with `ownerSession` set to the current session id.
- [ ] At `session_start`, `mono-goal` loads the `active` goals whose `ownerSession` is the current session id. A resumed session thus continues its goal.
- [ ] `/goal resume <workstream>` writes the current session id to `ownerSession`. The old owner stops its checks at its next check.
- [ ] Only the owner session runs checks and sends continuations.
- [ ] `mono-goal/package.json` declares `@hs1n/mono-desk-store`. `check:unused-deps` passes.
- [ ] `/goal off` sets the status to `cleared` and keeps the record.
- [ ] Store tests cover the migration, the owner rule, resume, and a database newer than the code.
- [ ] `packages/mono-goal/docs/architecture.md` replaces the rule "State lives in the extension closure".
- [ ] `npm run check` and `npm test` pass.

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
