# rpiv-todo

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the
`@hs1n/rpiv-*` family — never bump independently. Claude-Code-parity task management
for Pi. Registers a single multiplexed `todo` tool (action-discriminated:
create/update/list/get/delete/clear), the `/todos` slash command, a persistent
overlay widget mounted above the editor, and a global collapse/expand shortcut for it
(`pi.registerShortcut`, default `ctrl+shift+t`; `collapseKey: "off"` skips
registration entirely). **State is reconstructed by replaying the session branch — no
disk persistence.**

The module map, the dependency list, and the reducer/store/replay + widget-mount code
are in `details.md` beside this file. Read it when you are
changing state handling or the overlay's lifecycle wiring.

## Overlay Data Flow (rules)
- **Overflow layout is a selector** — `selectOverlayLayout(state, budget)` drops completed tasks first, then truncates the non-completed tail, reserving one summary row inside the budget (`state/selectors.ts`)
- **Completed-task hiding is a display state machine** — `completedTaskIdsPendingHide`/`hiddenCompletedTaskIds` snapshot per `agent_start` (`hideCompletedTasksFromPreviousTurn`), so completed rows vanish on the next turn rather than mid-turn
- **`renderCall` reads the foreground slot** — `ToolRenderContext` carries no session id, so render hooks render `getRenderState()`; child-session calls degrade to a `#id` suffix
- **Trailing spacer row** — the rendered widget is one line taller than `maxWidgetLines` by design (`withTrailingSpacer`)
- **One-column left margin** — `renderWidget`'s `truncate` prefixes one space and trims width by two, matching the `Text(line, 1, 0)` wrapper Pi gives array-form widgets, so the overlay lines up with mono-subagent's overview
- **Widget mount is lazy, idempotent, sid-gated** — the FIRST `hasUI` `session_start` claims the foreground render pointer; a child (distinct sid) is gated out of rebinding/disposing it. The overlay module loads through a memoized loader that clears rejected promises, latches poisoned-namespace errors (`isStaleOverlayModuleError` → `STALE_OVERLAY_MESSAGE` remedy), and pre-warms after a short delay; a `lifecycleGeneration` counter invalidates stale loads across `/reload`. Registration is a register-once `setWidget` factory whose `invalidate()` is a no-op (no cached strings) — later updates just `tui.requestRender()`

## Decisions, triage and the reminder (rules)
- **A decision is task data, not a status** — `Task.decision = { question, options?, answer? }`; `hasOpenDecision` (`state/selectors.ts`) is the one predicate every surface uses (overlay, `/todos`, envelope, reminder, triage). Keeping it out of `TaskStatus` leaves `VALID_TRANSITIONS` and replay of older sessions untouched
- **The reducer owns the decision invariants** — `nextDecision` in `state/state-reducer.ts` applies `decision` / `decisionOptions` / `answer`; completion with an open decision and an open decision on a completed task are `errorResult`s. It cannot tell who wrote an answer: "the model never answers" lives in the prompt guidance
- **Triage writes through the same seams as the tool** — `/todos triage` (`todo.ts`) runs `applyTaskMutation` → `commitState` → `pi.appendEntry(STATE_ENTRY_TYPE, …)` per answer, then refreshes the overlay through the `onChange` callback `index.ts` passes to `registerTodosCommand`, then asks the turn scheduler (`turnScheduler` from `@hs1n/mono-turn-kit`, source `"todo"`, one key for each triage) for one `rpiv-todo-triage` turn (`deliverAs: "followUp"`). The scheduler sends it with `triggerTurn` when the session is idle and no message is pending. It re-reads the task after each dialog, since the agent may have changed it meanwhile
- **Model-written text is sanitized before the terminal** — decision questions, options and the triage message go through `sanitizeTerminalText`, like subjects
- **The reminder is a persisted hidden message, never a system-prompt edit** — `before_agent_start` returns `{ message }` (`view/reminder.ts`, `display: false`), so the cached prefix stays stable; `index.ts` keeps the last text per sid and skips an unchanged one, and forgets it on `session_start`, `session_compact`/`session_tree` (the old one may be gone) and `session_shutdown`. `sessionReminder: false` is read per run
- **The decision notice fires once per set** — `notifyOpenDecisions` in `index.ts`, from `agent_end` and the foreground `session_start` (a resumed session), keyed by the open ids; an answered set clears it silently

## Architectural Boundaries
- **Status transitions are a single declarative table** — `Record<TaskStatus, ReadonlySet<TaskStatus>>` in `state/invariants.ts`, never an `if/switch` ladder; adding a status is a one-line edit and mistakes surface as data
- **NO replay from `tool_execution_end`** — `message_end` runs after, so the branch is stale; the widget reads live state via `getRenderState()` (the ctx-less foreground slot — `import { getRenderState } from "./state/store.js"`) instead
- **`TOOL_NAME`, `STATE_ENTRY_TYPE` and `WIDGET_KEY` are preserved verbatim** — renaming breaks session-history replay and persisted UI state
- **Delete is a tombstone** (`status: "deleted"`, terminal) — preserves ids so historic `blockedBy` references still resolve
- **NO disk persistence** — state derives entirely from the session branch via the `details` envelope: `todo.ts` `execute()` also appends it as a `rpiv-todo-state` custom entry (`pi.appendEntry`) for every state change (`changesState(op)`), because a call made through another tool (`ctx.executeTool`, e.g. codemode) never lands as a standalone `toolResult` — Pi's codemode persists its `store()` the same way
- **Mutation goes through `store.ts`** — reducer is pure; only `commitState` / `replaceState` / `evictSession` / `__resetState` write the session-slot Map (all keyed by sid); `setActiveRenderSession` / `clearActiveRenderSession` move the foreground pointer (a distinct concept, not a task-state writer)
- **`session_compact`/`session_tree` share one extracted `replayAndRefresh` handler** (`index.ts`) — swallows ONLY the known stale-ctx error (`isStaleCtxError`: auto-compaction races session disposal); other errors are real replay bugs and propagate; the overlay refresh is sid-gated to the foreground
- **Overlay teardown is try/finally** — `session_shutdown` always evicts the slot; the foreground's own shutdown (or an unknown/stale sid `""`, treated as foreground) then runs `todoOverlay?.dispose()` with `todoOverlay = undefined` + `clearActiveRenderSession()` in `finally` — `dispose()` can throw on a stale ui proxy, and a surviving pointer would target the already-evicted slot (overlay silently renders empty)

<important if="you are adding a new todo action">
## Adding an Action
1. Add the literal to the `TaskAction` union (`tool/types.ts`) and to the action `StringEnum` in the tool params schema (`tool/`)
2. Add the reducer branch in `state/state-reducer.ts` — extend the `Op` union and return `errorResult` on failures (errors are values, never throws); decide in `changesState` (compiler-enforced exhaustive over `Op`) whether the new op persists a replay snapshot
3. Extend the response-envelope's `formatContent` switch (`tool/response-envelope.ts`) — compiler-enforced exhaustive over `Op`; it owns content/details formatting
4. Hook renderers (action glyph, status glyph, status color) in the view layer; if status-changing, extend the `VALID_TRANSITIONS` table in `state/invariants.ts` + the overlay's status-glyph and line formatter
5. Update the `/todos` command if a new section is needed
6. Add a prompt-guideline bullet so the agent knows *when* to call it
</important>

<important if="you are customizing the overlay">
## Customizing the Overlay
- **Placement**: change `{ placement: "aboveEditor" }` to `"belowEditor"` in `setWidget`
- **Line cap**: config field `maxWidgetLines` (default 12, floor of 3), read fresh via `getMaxWidgetLines()` at render time — no `/reload`; overflow math adapts automatically (see `selectOverlayLayout`). Exception: when Pi's tool-output expansion mode is on (`uiCtx.getToolsExpanded?.() === true`, optional-chained for hosts predating it), the render bypasses the cap and budgets all visible tasks so Pi's expand shortcut also expands this widget
- **Collapse key**: config field `collapseKey` (default `ctrl+shift+t`, `"off"` disables) — validated strictly against pi-tui's KeyId grammar by `@hs1n/rpiv-config`'s `keyspec.ts` (`isValidCollapseKeySpec`/`resolveCollapseKeySpec`; this package keeps only its own default) so a typo cannot silently consume bare keypresses; resolved once at factory scope, so a change needs `/reload` to re-bind; `toggleCollapse()` forces `requestRender(true)` on the height step, and the collapsed view renders a dim expand hint (static label when the key is `"off"` mid-session)
- **Glyphs / heading**: the status-glyph palette is the only glyph coupling site; the heading-color/icon/text triple lives in `renderWidget`
- Theme always via `theme.fg(...)` — never raw ANSI; use `truncateToWidth` for every line
</important>
