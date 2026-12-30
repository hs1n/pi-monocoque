# Spec: one scheduler for automatic turns (`mono-turn-kit`)

**Status:** done. Record: ADR-0025 (accepted).

## Problem

Five sources start a turn with no user prompt. They are a goal continuation, a desk answer, a
todo nudge, a bash-guard resume and a loop turn. Each one checks idle on its own and calls
`pi.sendMessage(…, { triggerTurn: true })`. Two of them can start turns after one settled run.
No limit covers all automatic turns of a session.

## Interface

```ts
// packages/mono-turn-kit/index.ts
export type TurnSource = "desk" | "bash-guard" | "goal" | "todo" | "loop";

export interface TurnRequest {
	source: TurnSource;
	key: string;              // a second request with the same source and key replaces the first
	message: { customType: string; content: string; display: boolean; details?: unknown };
	deliverAs?: "followUp";   // as the source sends today
	expiresAt?: number;       // ms epoch; a stale request is dropped, not sent
}

export interface TurnScheduler {
	request(req: TurnRequest): void;
	cancel(source: TurnSource, key?: string): void;
	pending(): readonly TurnRequest[];
}

/** One scheduler for each session id; it subscribes to the hooks it needs once. */
export function turnScheduler(pi: ExtensionAPI, ctx: ExtensionContext): TurnScheduler;
```

## Rules

1. **Idle only.** Send when `ctx.isIdle()` and `!ctx.hasPendingMessages()`. Never during a
   compaction. If not idle, wait for the next `agent_settled`.
2. **One for each settled run.** After a send, no other automatic send until that turn settles.
3. **Priority:** `desk` > `bash-guard` > `goal` > `todo` > `loop`. Same priority: first in.
4. **Replace on the same key.** `request` with an existing (source, key) replaces the message.
5. **Expiry.** A request past `expiresAt` is dropped with no send.
6. **Session budget.** `maxAutoTurns` (default 50) automatic sends in a row with no `input` of
   source `interactive` or `rpc`. At the limit, stop and notify once:
   `Automatic turns paused after 50 in a row. Type a prompt to go on.` A user prompt resets the
   count. Only `goal` and `loop` sends count. Config: `~/.config/mono-turn-kit/config.json`; a bad file gives the strict value
   (ADR-0021).
7. **Session end.** `session_shutdown` drops all requests and clears the slot for that session.
8. **Shared state.** `globalThis[Symbol.for("mono-turn-kit.v1")]` holds a map from session id to
   the queue. The hooks are registered once for each `pi` object. A reset `__resetTurnKit()` goes
   into `test/setup.ts`.

## Migration order (one ticket each)

1. [x] The library, with fake-timer tests for rules 1-8. No consumer yet.
2. [x] **Check first:** do two extensions that import one library get one module instance in Pi
   1.8.0 and 1.12.0? Write the result in the library docs. The design works either way.
3. [x] `mono-loop`: replace its own idle check and send.
4. [x] `mono-goal`: the continuation. Keep its stale-message replace in `before_agent_start`.
5. [x] `mono-desk`: the answer delivery and the release of lost follow-ups.
6. [x] `mono-bash-guard`: the resume after a wait. Keep the 200 ms poll for the wait itself.
7. [x] `rpiv-todo`: the nudge.
8. [x] `docs/security.md` § 5: one "Automatic turns" row. `CONTEXT.md`: the term "automatic turn".

Each consumer ticket keeps the tests of that package passing. It adds one test: its turn goes
through the scheduler.

## Acceptance

- With goal, desk and loop all waiting after one settled run, one turn starts: the desk answer.
  The goal and loop turns follow, one after each settled run.
- 51 automatic turns in a row with no user prompt: the 51st is not sent, and one notice shows.
- `npm test`, `npm run check` and `npm run smoke:load` pass; the manifest checks list the new
  library only where a library belongs.

## Decisions (the user, 2026-12-30)

1. The priority order is `desk` > `bash-guard` > `goal` > `todo` > `loop`.
2. The session budget is 50 automatic turns in a row.
3. Only a `goal` continuation and a `loop` turn count toward the budget. A `desk` answer, a
   `todo` triage answer and a `bash-guard` resume go through the scheduler for their order, but
   do not count. Each follows a decision of the user.
