# mono-loop

Pi extension in `pi-monocoque`. Lockstep version with the rest of the family. It is in the root
`pi` manifest and in `CORE` of `scripts/fork-pi-install.sh`. ADR-0020 sets its boundary: the loop
is a timer, not a workflow.

## Responsibility

`/loop` repeats one user prompt as new turns of the current session. It waits, sends and counts.
It does not judge, plan or dispatch. When a `/goal` is active, `mono-goal` checks loop runs as
it checks other runs. `mono-loop` does not import `mono-goal`.

## Module map
```
index.ts   — the extension: the loop state in the factory closure, the request to the turn
             scheduler (@hs1n/mono-turn-kit), the timers, the limits, /loop, the loop_next tool
             and the event hooks
parse.ts   — parseLoopCommand (status, off, resume, start, error), formatDelay, clockTime
turn.ts    — turnContent (header line, prompt, self-paced rule), nextSelfPacedDelay,
             clampNextSeconds, reminderText, the message types and the tool name
config.ts  — loadLoopConfig: the four limits from ~/.config/mono-loop/config.json, strict defaults
```

## Rules

- **All state is in the factory closure.** No module-level state of its own, so `test/setup.ts`
  needs no loop reset. The turn scheduler has a global slot, and `test/setup.ts` resets it. One
  loop per extension instance, thus one per session.
- **The scheduler sends the turn (ADR-0025).** When the timer fires, `trySend` asks
  `turnScheduler(pi, ctx).request(...)` for one turn: source `"loop"`, key `LOOP_REQUEST_KEY`,
  the `mono-loop` message, no `deliverAs`, and `expiresAt` at the wall-time deadline. It asks only
  when the loop is not paused and no loop turn waits, starts or runs. The loop never calls
  `sendMessage` with `triggerTurn` and has no idle check. The scheduler sends when `isIdle()` is
  true and `hasPendingMessages()` is false (thus not during a compaction), one automatic turn for
  each settled run, with `loop` last in its priority order. It polls each 1 s while the session is
  busy and arms again at `agent_settled`, `session_compact` and `session_compact_failed`. Thus the
  loop's old 5 s retry is not necessary. The internal turn count goes up at the request. The
  status line, `/loop` and the reminder show the sent turns: a turn that waits in the scheduler
  (`pending()`) is not counted there.
- **Cancel.** `end` (`/loop off`, a limit stop, the model's stop, `session_start`,
  `session_shutdown`) and the pause after an abort call `cancel("loop", LOOP_REQUEST_KEY)` on the
  handle of the last request. The scheduler also drops its queue at `session_shutdown`. A sent
  turn of an old loop gets the follow-up text below.
- **The loop's own run.** The message has `details: { loopId, turn }`. `before_agent_start` with
  `customType: "mono-loop"`, the current `loopId` and the last `turn` claims the run. The next
  `agent_start` marks it as running, and the next `agent_settled` ends it. Another run never
  restarts the timer, pauses the loop or counts as a failure. A message of an old loop or an
  old turn gets a follow-up text that says not to act on it.
- **A run that never starts.** Pi emits no `agent_settled` when a run fails before
  `agent_start`. From the request, a poll (`SEND_POLL_MS`, 1 s) checks `pending()`. While the
  request waits there, no run failed. When the request is gone, the scheduler sent it, and the
  watchdog (`START_TIMEOUT_MS`, 120 s) runs from that observed send to `agent_start`. A request
  that is gone after the deadline expired in the scheduler: the loop stops with the time notice.
  When the watchdog fires with no open run and an idle agent, it counts a failed run and goes on. A `sendMessage` that throws is caught by
  the scheduler, so it shows as this watchdog failure. Other settle
  handlers, such as a goal check, can delay the start of a deferred send. Thus a turn that starts
  after the watchdog is still accepted, and the watchdog's failure is taken back.
- **The timer starts at the settle.** `schedule` arms an unref'd `setTimeout` for the interval,
  or for the time to the wall-time deadline when that is shorter. A timer cut to the deadline
  ends the loop with the time notice and sends nothing. Thus the time limit stops a loop on time,
  also inside a long interval.
- **Limits.** `limitStop` checks, in this order: failed runs in a row, turns, wall time and spend.
  It runs after the loop's own settle and before each request. While a request waits, each
  `agent_end` and `agent_settled` of another run checks the time and the spend again, and a stop
  cancels the request. The spend is
  `costSince(getEntries(), startedAt)` from `@hs1n/mono-sidecall`, from the fixed start each time.
  A failure is an aborted run, or a run whose last assistant message in its newest `agent_end`
  has `stopReason: "error"`. A `session_compact_failed` that is not `aborted` also makes the run
  a failure. A later `session_compact` of the same run takes this back. Pi compacts after
  `agent_end` and before `agent_settled`, so the flag is set before the settle. A good run sets
  the count to 0.
- **Abort pauses.** An aborted loop run counts as a failure and then pauses the loop, unless a
  limit stops it. `/loop resume` keeps all counters and sends at once.
- **Self-paced delay.** `loop_next` only records the request; the last call of a run wins. At the
  settle: `stop` ends the loop with the reason. Else the delay is clamped to [60, 3600]. From the
  third noop in a row it is two times the request, at most 3600. No call gives 1200 s, and the
  next prompt says so once. The tool has `defaultActive: false`; the loop turns it on at a
  self-paced start and off at every end. `session_start` strips a leftover. A call outside a
  self-paced loop run is an `isError` result with `details.error`.
- **The reminder after a compaction.** A successful `session_compact` marks the loop's reminder
  as due. The next `before_agent_start` that is not a loop turn gets the `loop` section of the
  hidden state note of `@hs1n/mono-turn-kit`. A superseded loop message keeps it due. The
  provider is registered before the loop's own `before_agent_start` handler and reads the run
  from the event, so the note sees the loop state as the run came. It has the mode, the turn count, the
  paused state and the prompt. It says not to do the loop prompt and not to call `loop_next` in
  that run. A loop turn clears the flag and gets no reminder, because its own text has all of
  it. A failed compaction drops no context, so it marks nothing. The flag is on the loop, so an
  end drops it. A tree jump does not mark it.
- **Config fails closed.** A config file that exists but is not a JSON object gives the default
  limits. `/loop` warns once per file version. A bad value of one key gives its default.
- **Timers never throw.** Each timer callback is wrapped in `try`/`catch`, because its `ctx` can
  be stale. The status refresh interval (`STATUS_REFRESH_MS`) is unref'd and cleared at each end.
- **Session only.** `session_start` and `session_shutdown` end the loop. A `/loop` that awaits the
  replace dialog checks the session epoch and the loop again after the dialog.
