# mono-turn-kit

Library (not published) in `pi-monocoque`. Lockstep version with the rest of the family. Do not
bump it alone. It is **not** a Pi extension: it has no `pi` field, no line in the root `pi`
manifest and no entry in `scripts/fork-pi-install.sh` `CORE`. The decision is ADR-0025. The spec is
`.scratch/turn-scheduler/spec.md`.

## Responsibility

The start of each automatic turn: a turn that starts with no user prompt. A sibling calls
`turnScheduler(pi, ctx).request(...)`. It does not call `pi.sendMessage` with `triggerTurn`
itself. The library owns the order, the idle check and the session budget. It does not own the
message text or the decision to ask for a turn. Each source keeps those.

## Module map

```
index.ts      — barrel: turnScheduler, TurnRequest, TurnScheduler, TurnSource, PRIORITY,
                the timing constants, loadTurnKitConfig, __resetTurnKit, and the state note
                exports (stateNote, KEEP_DUE, STATE_NOTE_*, formatStateNote, __resetStateNote)
scheduler.ts  — the shared state, the hooks, the timer and the choice of the next send
state-note.ts — the one hidden message after a compaction or a tree jump
config.ts     — ~/.config/mono-turn-kit/config.json: maxAutoTurns, the strict value on a bad file
```

## Rules

1. **Idle only.** A send happens only when `ctx.isIdle()` is true and `ctx.hasPendingMessages()`
   is false. In Pi 1.8.0, `isIdle` is false during a compaction (`agent-session.js`: `isIdle` is
   `!this._isAgentRunActive && !this.isCompacting`). While the session is busy, the timer polls
   each `BUSY_POLL_MS` (1 s). `agent_settled`, `session_compact` and `session_compact_failed` arm
   the timer again.
2. **One for each settled run.** After a send, no other automatic send goes until an
   `agent_settled` event. A `sendMessage` that throws frees the slot at once. A run can begin to
   start and then fail with no `agent_start`, for example with no model. Then the session goes
   idle again, and after `SEND_GRACE_MS` (5 s) the slot is free. A send that Pi deferred stays in
   flight until its run settles. Pi 1.8.0 defers a `triggerTurn` send that comes while the
   `agent_settled` handlers run (`_deferredSettledActions`). The session stays idle during that
   time. The scheduler sees the difference right after the send: `_startRun` marks the run active
   in the same tick, so a busy session means a start, and an idle one means a deferred send.
3. **Priority.** `desk` > `bash-guard` > `goal` > `todo` > `loop`. Within one source, first in
   goes first.
4. **Replace on the same key.** A request with the same source and key replaces the message of the
   waiting one. It keeps its place in the queue.
5. **Expiry.** A request past `expiresAt` is dropped with no send.
6. **Session budget.** At most `maxAutoTurns` (default 50) counted sends in a row. An `input` of
   source `interactive` or `rpc` resets the count. An `extension` input does not. Only `goal`
   and `loop` sends count (`COUNTED_SOURCES`). A `desk`, `todo` or `bash-guard` send follows a
   user decision: it does not count, and it still goes at the limit. At the limit the scheduler shows one
   notice: `Automatic turns paused after 50 in a row. Type a prompt to go on.` The blocked
   requests stay in the queue.
7. **Session end.** `session_shutdown` stops the timer, drops all requests and deletes the slot of
   that session. A handle from before the shutdown then does nothing.
8. **Shared state.** `globalThis[Symbol.for("mono-turn-kit.v1")]` holds `{ version: 1, sessions,
   hooked, warned, seq }`. The hooks are registered once for each `pi` object. `__resetTurnKit()`
   stops each timer and deletes the slot; `test/setup.ts` calls it in `beforeEach`.

### No send from inside a call

`request` and the hooks never send. They arm one timer for the session. The send happens when the
timer fires, `SETTLE_DELAY_MS` (100 ms) after a request or a settled run. Thus all requests of one
settled run are in the queue before the choice. The load order of the extensions does not change
the choice. A source that awaits a slow check inside its own `agent_settled` handler can miss that
choice. Its turn then goes after the next settled run.

The extension API gives no signal for the end of an `agent_settled` emission. Thus a send can be
deferred before a slow source makes its request. That source then goes after the next run.

After an `input` event the scheduler waits `INPUT_HOLD_MS` (1 s). Thus a user prompt starts its run
before an automatic send.

### Many hooks, one session

Each extension has its own `pi` object, so one session can have many sets of hooks. In Pi 1.8.0,
`ExtensionRunner.emit` gives the same event object to each handler and awaits each one in turn.
The first hook that sees an `agent_settled` event object takes it. The other hooks ignore that
object. Thus one settled run frees the slot once. The send goes through the `pi` object of the
extension that made the request.

## The state note

After a compaction or a tree jump, the summary model can drop the state of a sibling. Each sibling
gives its own section with `stateNote(pi).provide(source, build)`. The library owns only the
sending: the next run gets one hidden message, not one for each sibling. Each sibling keeps its own
text and its own rules.

1. **One message.** `customType: "mono-state-note"`, `display: false`,
   `details: { sections: [...] }`. The sections go in a fixed order: `goal`, `loop`, `desk`, `web`.
   Each has a `[source]` label under one header.
2. **Due.** `session_compact` and `session_tree` make the sources of each registrant due for the
   session. A registrant marks only its own sources, so two registrants do not set one twice.
   Each sibling calls `note.start(ctx)` first in its own `session_start` handler: it drops the
   due sources of that registrant, then makes its `dueAtStart` sources due (a start, a resume or
   a reload has no compaction event). `rpiv-web-tools` uses `dueAtStart`. A registrant that sees a
   session first at another hook binds then, and its `dueAtStart` sources become due then.
3. **Build.** `build(ctx, event)` returns the section text, `undefined` (nothing to say; the source
   is no longer due) or `KEEP_DUE` (the state cannot be read now, or this run is not the right
   one). `KEEP_DUE` and a build that throws keep only that source due for the next run.
   `KEEP_DUE` is `Symbol.for(...)`, so all copies of the module see one value.
4. **Cap.** At most `STATE_NOTE_LIMIT` (2400) code points, header, labels and markers included.
   Only a note over the cap is cut. Each section gets a fair share, shortest first, so a short
   section (the web rule) is not cut. A long section loses its middle, with
   `[... cut to fit the note ...]`: its first and last lines stay, where the siblings put their rules.
5. **One sender for each run.** In Pi 1.8.0, `emitBeforeAgentStart` makes a new event object for each
   handler but one `ctx` object for each emission. The first registrant whose handler sees a new
   `ctx` takes the run and builds all sections. The other registrants of that emission return
   nothing. A registrant that sees the same `ctx` again is in a new emission (a mock test reuses one
   `ctx`).
6. **Order of hooks.** The first registrant builds the sections before the other siblings' own
   `before_agent_start` handlers run. Thus a build reads the run from the event and must not depend
   on its own handler. Each sibling calls `provide` before it registers its own handler.
7. **Shared state.** `globalThis[Symbol.for("mono-turn-kit.state-note.v1")]` holds `{ version: 1,
   sessions, registrants }`, apart from the scheduler slot. A session slot has the bound providers,
   the bound registrants and the due sources. The note adds no `session_start` or
   `session_shutdown` hook of its own: each sibling calls `note.start(ctx)` and `note.end(ctx)`
   from its own handlers. `end` deletes the session slot, so no build of an old module copy runs
   after a reload.
   `__resetStateNote()` deletes the slot; `test/setup.ts` calls it in `beforeEach`.

## Config

`~/.config/mono-turn-kit/config.json`, read through `@hs1n/rpiv-config` at each budget check. Thus a
hand edit applies without `/reload`. ADR-0021 applies. A file that exists but is not a JSON object
gives the strict value, 50. It warns once for each version (`path@mtime`) of the file. The
warn-once set is in the shared slot, so two copies of the module warn once together. In a file
that parses, a `maxAutoTurns` that is not an integer of 1 or more gives the default, 50.

## Module instances in Pi (ticket 2 of the spec)

**Question:** do two extensions that import one library get one module instance?

**Answer for Pi 1.8.0: no. Each extension gets its own copy.** The global slot is thus necessary.

Evidence from the source, `@earendil-works/pi-coding-agent@1.8.0`:

- `dist/core/extensions/loader.js`, `loadExtensionModule`: for each extension path, Pi calls
  `createJiti(import.meta.url, { moduleCache: false, ...resolutionOptions })` and then
  `jiti.import(path, { default: true })`. Each extension gets a new jiti instance, with no module
  cache. Pi caches only the factory function of each entry path (`extensionCache`), not the
  modules that the entry imports.
- The `pi` bin is `dist/bundle/cli.js`. The bundled loader
  (`dist/bundle/chunks/chunk-F5RK6SS3.js`) makes the same call: `moduleCache: !1`, with
  `virtualModules` and `tryNative: !1`.

Evidence from a probe (`.artifacts/turn-kit-probe/`, not committed). Two entry files `a/index.ts`
and `b/index.ts` import one shared module. The module adds 1 to a counter in `globalThis` when it
is evaluated, and exports an object.

| Loader | Import form | Evaluations | Same exported object |
|---|---|---|---|
| `dist/core/extensions/loader.js` `loadExtensions` | relative path | 2 | no |
| `dist/core/extensions/loader.js` `loadExtensions` | bare specifier, package in `node_modules` | 2 | no |
| `dist/bundle/index.js` `discoverAndLoadExtensions` | relative path | 2 | no |
| `dist/bundle/index.js` `discoverAndLoadExtensions` | bare specifier, package in `node_modules` | 2 | no |

Consequences for this library:

- A module-level variable is not shared between extensions. All state is in the global slot.
- Each copy of `registerHooks` sees a different module, so the record of hooked `pi` objects is in
  the slot too.
- A `/reload` loads new copies. The slot survives, but `session_shutdown` deletes the session entry
  first, so a new copy starts with an empty queue.

**Pi 1.12.0: UNVERIFIED.** Only 1.8.0 is installed in this repo, and the check did not install
another version. The design does not depend on the answer: the global slot works with one copy or
with many.
