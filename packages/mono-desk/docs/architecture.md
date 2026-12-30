# mono-desk

Pi extension in `pi-monocoque`. Lockstep version with the rest of the family. Storage is
`@hs1n/mono-desk-store`; this package owns the `desk` tool, `/desk`, the answer watcher and the
footer. It is the only user interface of the desk.

## Module map
```
index.ts   — extension entry: registerDeskTool, registerDeskCommand, session_start → watcher.start
             (with ctx.ui when there is a UI) and startPresence (only with a UI),
             agent_start → working, tool_execution_start/end of ask_user_question → waiting,
             session_tree → notePresenceMessage, message_end → watcher.onMessageEnd,
             agent_settled → watcher.onSettled + idle; tool_execution_end, agent_settled and
             session_shutdown → watcher.closeDialog; session_shutdown → watcher.stop + close;
             the "desk" section of the state note of @hs1n/mono-turn-kit: after a compaction or a
             tree jump, the next run gets this session's open decisions (formatOpenReminder); a desk
             that cannot be opened or read keeps the section due
presence.ts — the foreground session on the desk: startPresence, presenceTick (register,
             heartbeat every HEARTBEAT_MS, title refresh every TITLE_REFRESH_MS), setPresenceStatus
             (agent_start/agent_settled), notePresenceMessage (last user/assistant message age),
             noteQuestion/syncQuestionStatus (waiting), setPresenceRole
             (/desk role), stopPresence; formatTitle, formatRelative, normalizeRole, resolveRole, uniqueRole
board.ts — the TUI board (a pi-tui Component): layout, colour and keys only; text from render.ts
command.ts — `/desk` (the board in the TUI, ui.select/ui.input elsewhere), `/desk role <name>`,
             `/desk bell [on|off]`, `/desk wrap` (behind a ui.confirm), `/desk doctor`,
             `/desk export [<workstream>]`, `/desk help`; delegates all display text to render.ts
doctor.ts  — `/desk doctor`: a read-only health report through inspectDesk (no create, no
             migration, no prune); a session is stale after SESSION_STALE_MS (30 s) with no report
export.ts  — `/desk export`: one or all open workstreams as Markdown under .artifacts/ (else
             the project folder); never replaces a file; askers named as /desk names them
desk.ts    — getDesk/closeDesk (one connection per process), runDesk (the seven actions),
             PROMPT_GUIDELINES; re-exports DATA_NOTE, LIST_LIMIT, sourceFor
render.ts  — the single presenter for every surface: `clean()` from `@hs1n/mono-store-kit`
             lives here only; describeAsker (live-session lookup plus safe label), decision
             label/detail/record and shared metadata formatter, option/context/workstream
             formatting, tool list/get results, `/desk` overview, footer, notices, follow-up
             and wrap prompts; cut/noticeQuestion truncation
dialog.ts  — the `ask_user_question` bridge's channel names and text: dialogQuestions,
             dialogDecision (one copy per question), DIALOG_VIA and the notices
dialog-watch.ts — the dialog state in one record (DialogState) and its steps: copyDialog,
             noteTaken, answerDialogs, closeDialogs, dropOrphanCopies
watcher.ts — the answer watcher, behind the small `watcher` interface (start, stop,
             watchDecision, unwatchDecision, resolveAsUser, undoAsUser, refresh, closeDialog,
             takeUnreadReplies, setBoardOpen, onMessageEnd, onSettled, noteOpenError): state
             record, tick loop, PRAGMA data_version watch, follow-up request (through the turn
             scheduler of `@hs1n/mono-turn-kit`) and retry, wrap-up
             request, new/overdue notices, footer updating (text from render.ts); __resetDesk
schema.ts  — TOOL_NAME "desk", ANSWER_MESSAGE_TYPE "mono-desk-answer", DeskParamsSchema,
             DeskOutputSchema
```

## Actions

| Action | Needs | Does |
| --- | --- | --- |
| `ask` | `question` | Adds an open decision, `source: pi:<sessionId>`, and watches it. In a session with no UI (`ctx.hasUI` false), the result gets one more sentence (`HEADLESS_ASK_NOTE`): the user answers in another session, so the agent must not wait |
| `answer` | `id`, `answer` | Decides it with `answeredBy: "agent"`; refused unless this session raised it — the user answered in this chat |
| `withdraw` | `id` | Withdraws it with `withdrawnBy: "agent"`; refused unless this session raised it |
| `revise` | `id`, one of `question`, `context`, `options`, `recommended` | Changes those fields; it stays open. Refused unless this session raised it, and for a dialog copy |
| `get` | `id` | One decision |
| `list` | — | Open decisions and live workstreams, at most `LIST_LIMIT` (30) of each, then "… and N more" |
| `track` | `name` | Creates or patches a workstream, as the calling session's (`source`); `""` clears `next`, `blockedOn`, `owner`. A `blockedOn` that names the user adds a note to raise a decision with `ask` |

`ask` without a `workstream` files the decision under the workstream this session tracked last
(this process's own last track, else `trackedBy`), unless that one is done.

A store error (`DeskError`) or a missing field throws, which Pi reports as a failed call. Every
successful result carries `structuredContent`, and the tool declares `outputSchema` for it. A
codemode script reads `structuredContent` in place of the text, so it is the same view the text
gives, not `details`: text through `clean()`, the asker as `from` (never a `source` or session
id), and `note: DATA_NOTE`. `details` keeps the raw records for this extension's renderer.

## `/desk`

In the TUI (`ctx.mode === "tui"`), `/desk` and `alt+k` mount the board with `ui.custom`: the
open decisions on top (overdue first, a window of eight rows that follows the selection), the
selected one below with its header, question, context (four lines until `e`) and its choices,
and `Tab` through **Today** (resolved since local midnight, newest first, with who resolved it)
and the workstreams and sessions. A number key answers with that option at once;
`Enter` moves into the choices; `t` types an answer and `w` withdraws, both asked outside the
board (`ui.input`, `ui.confirm`). The board never writes: it ends with a `BoardAction`,
`command.ts` records it as the select flow does, and mounts the board again on the same decision
until the user closes it. While mounted it reads the desk every second (`BOARD_REFRESH_MS`, for
the undo countdown), keeping the selection on the same id.

Question dialogs: on `rpiv:ask-user:prompt` with `answerable: true` (the watcher listens on Pi's
event bus; the tool sets it for a TUI questionnaire), `copyDialog` (`dialog-watch.ts`) adds one decision per question (`dialog.ts` `dialogDecision`: the first line as the question, the
labels as options, a `(Recommended)` label as `recommended`, the rest folded into a one-paragraph
context), all or none. `checkAnswers` skips them; `answerDialogs` emits `rpiv:ask-user:answer` (channel names only, no
import) once every copy is decided by the user (`answeredBy: "user"`) and past the undo window.
The tool sends `rpiv:ask-user:answered` only when the dialog closes with that answer; the copies
are then marked delivered, at the next tick or by `closeDialogs` if the dialog closes first.
After more than `DIALOG_ACK_TICKS` ticks without it they are dropped and the asking session gets a notice. A late prompt
for a dialog that already closed gets no copies. `tool_execution_end`, `agent_settled` and
shutdown call `closeDialog`, which drops copies never delivered; a copy step that fails drops
what it added. At load, `dropOrphanCopies` deletes this session's copies of a dialog that is not
open (Pi was killed), so they are never delivered as ordinary answers. They cannot be asked back
(the agent is inside the dialog), and the agent's own `answer` and `revise` refuse them.

Narrow terminals: the head cuts its title with `…` before it cuts the tabs; below about 45
columns it shows only the current tab (`[Workstreams]`), after as much of the title as fits.

Order and mouse: `deskOrder` takes a `blocking` predicate (`command.ts` `blockingFor`, cached per
source) so a decision whose live asker is `idle` or `waiting` (`isBlocking`) sorts after the
overdue ones. The board answers mouse events (`handleMouse`), which Pi sends only in fullscreen
mode: each render records line → target (row, choice, Today row) and the tab columns, so a click
maps without a second layout pass. Every mouse action has a key.

Ask back: `c` (only for a decision from a running Pi session, `canAskBack`) asks for the question
with `ui.input` and calls `askBack`. The asking session's watcher, in `checkAnswers`, sends each
open watched decision with an undelivered question back as a `mono-desk-question` follow-up
(a turn-scheduler request, `followUp`, key `question:<id>`), keyed by id and `askedBackAt` in
`questionsInFlight`. It is marked
delivered on `message_end`, and released on `agent_settled` or after idle ticks, as answers are.
The agent replies with `revise`, allowed only for the session that raised the decision. The
board shows the pending question until then and `revised <age> (<revisionNote>)` in the header
after (the dialog detail too), so a recommendation that moved is said before a pick; the
watcher of every other session announces a newer `revisedAt` once (`revisedSeen`, seeded at
load so old revisions stay quiet).

Recommended and snooze: `ask` takes `recommended` as an option's text (the store refuses one
not offered). The board marks that choice `★ recommended`, and Enter into the choices starts on
it. `s` snoozes for an hour (`SNOOZE_MS`), `S` until 09:00 tomorrow (`tomorrowMorning`), both
through `snoozeDecision`; `s` or `S` on a snoozed decision wakes it. `isSnoozed` drives the
rest: snoozed decisions sort last and dim, leave the footer's count and the board title (both add
`N snoozed`), and get no overdue notice while snoozed. The watcher keeps `snoozedSeen`: a
decision that was seen snoozed and whose snooze ran out (it still has a `snoozedUntil`) is
announced once; one woken with `s` has no time left and is not.

Undo: after an answer or a withdrawal the board shows `✓ Answered #<id> → <answer>  u undo (<s>s)`
while `isUndoable` holds (`UNDO_MS`, 10 s). `u` there, or on an undoable row of Today, ends with
`{ kind: "undo" }`, and `watcher.undoAsUser` calls `reopenDecision`. The watcher of the asking
session does not deliver a user's resolution while it is undoable, and keeps `dirty` set while
one is held, since the end of a hold changes nothing in the file. So an undo never reaches the
agent, and every answer arrives 10 s late; the notice says so. After an answer the board is
mounted with `closeWhenClear`: once nothing is open and nothing can be undone, and only on the
Decisions tab, it closes itself and says the desk is clear; it waits until no key came for
`CLOSE_QUIET_MS` (3 s, a click counts too), so keys typed at the board rarely spill into the editor. A key with no meaning there (a number past the options, any key in the
overview) does nothing. Outside the TUI (RPC hosts) `/desk` uses the dialogs below.

`/desk`, or the `alt+k` shortcut, lists the open decisions with `ui.select`: snoozed last,
overdue first, then a decision whose asker is blocking, then by id (`deskOrder`); the title
counts the overdue ones. Each entry is `#<id> <question> · <asker> · <age>[ · overdue]`: the id
keeps two equal questions apart; the asker is the live role, `an ended session`, or an external
asker as `<requester or tag> (external)`, so it cannot pose as a role. The detail says
`just now` for a fresh decision, marks an overdue due time, and leaves out a requester that
repeats the asker; free text there stays quoted.

Overview: the last entry, `Workstreams and sessions (<counts>)`, shows `formatOverview` in a
notice: the live sessions with their status in words (`ready`, `working`, `your turn`, `asking
you`), then the workstream changes since the user's last `/desk wrap` within a day (else the
last day: `workstreamSince`, `formatWorkstreamEvent`, at most 8 lines, older ones counted; each
line ends `(you)` for the user's change and `(<role>)` for an agent's when its session's role is
not the workstream's name, and the user's questions show as `asked "…"` or `took back the
question`), then the workstreams (blocked first) with status, next step, blocker, how many open
decisions name it, the live session that tracks it (`no session` once that session is gone),
and how long ago they changed (`(stale)` when active and no agent tracked it, by `trackedAt`,
for `WORKSTREAM_STALE_MS`, 2 h; a row no session tracked goes by `updatedAt`;
`workstreamStateOf`). A wrap mark ahead of this clock shows the last day instead. With a wrap mark and no change since, the section is one line,
`Since you wrapped up (HH:MM): no changes yet.`; with no mark and no change it is left out.

Workstream edits: on the board's Workstreams tab the workstreams are rows (`boardWorkstreams`),
one line each except the selected one, which wraps onto up to three (`SELECTED_ROW_LINES`) so
all its facts show: `n` sets the next step and `b` what it is blocked on with
`ui.input`, `d` marks it done after a confirm (and clears what it is blocked on); the workstreams done
today (`listDoneSince` from local midnight) stay last on the tab, and `d` on one reopens it as
`active` (only `d`, `c` and Enter act on such a row; the dialogs of an RPC host list open ones only), and Enter jumps to its first open decision that
is not snoozed. Pi's input has a placeholder, not a prefilled value, so the current text is in
the title (quoted, cleaned), an empty field cancels, and `-` clears the field (for `b`, unblocks
it). A dialog host gets the same edits without the board: after the overview (from its entry,
or when nothing waits) a `ui.select` lists the workstreams as the board does (today's done ones last, offering only
`Reopen it` and the ask), then what
to change (`editWorkstreamsInDialogs`; labels that read the same get a `(2)`, `(3)`… suffix,
which only keeps the choices apart); Back or escape on that returns to the list, escape on the
list leaves `/desk`. These edits are the user's (`{ by: "user" }`): the workstream keeps its
`source` and `trackedAt`. A workstream gone before or after the dialog is not recreated; the
user is told.

Workstream questions and replies: `c` (when a live Pi session tracks it; with none, it takes
back a question left waiting) asks that session a question (`askWorkstream`); the row shows
`you asked "…" (not delivered yet | waiting for its reply)` until that session's next track
after delivery clears it. The tracking session's watcher sends one `mono-desk-workstream`
follow-up for each workstream (key `workstream:<lower-case name>`) with the user's edits it was
not told of and the question
(`workstreamNews`, `formatWorkstreamNews`), held in flight like an answer and marked on
`message_end` (`markWorkstreamAskDelivered`, `markEditsDelivered`); dropped, it is sent again
after `agent_settled`. Edits with nothing to say (a workstream created empty) are marked seen
without a follow-up, so they start no turn. The session answers with `track` and `reply`: the
reply shows on the row for a day (`REPLY_SHOWN_MS`; the row shows the newer of the question and
the reply; a reply counts as an update, and the same reply again is not logged) and in the
change log, and every other session with a UI gets one notice (`repliedSeen`, as
`revisedSeen`). The footer keeps `replied: api` (`unreadReplies`) until `/desk` is opened in
that session (`takeUnreadReplies`; the open board's refresh takes them too: the notice carried the reply);
the board then opens on that row when nothing waits to be decided. While the board is open
(`watcher.setBoardOpen`, its dialogs included) the footer leaves out its way in
(`/desk or alt+k`). Reply notices are not held back while it is open: a row off screen, cut,
or on another tab would leave a reply unseen.

Empty desk: with no open decision, `/desk` shows the overview at once; on a brand-new desk (no
workstream, no other session) it explains what the desk is for instead (`EMPTY_DESK_TEXT`).

Choosing a decision opens a second `ui.select`. Its title has a first line with no desk text but
the role (`Decision #3 from api, 2h ago`), because Pi reports that line as the program status.
Then come the question, the context (cut at 600 characters; `Show the full context` shows all),
requester, due date and workstream. When the asking session does not run (as after `/new`, which
gives the session a new id), the title says that it gets the answer when it is resumed. The
choices are the options, numbered (`1. Postgres`), so a cleaned option cannot match another
choice, then `Type an answer` (`ui.input`; empty or cancel goes back), `Withdraw`, `Ask the
asker a question` (when it can be asked back), `Snooze for an hour` (or `Wake it from
snooze`), `Show the full context` when the context is long, and `Back`. The stored option is written, not its label.

Every resolution, on the board or in these dialogs, is checked against the decision's
`revisedAt` as the user saw it, again after the input and confirm waits: when the asker revised it
meanwhile (the options may differ), nothing is recorded, `/desk` says so, and the decision is
shown again.

`watcher.resolveAsUser` writes with `answeredBy: "user"` / `withdrawnBy: "user"`, for any session's
decision: the user is the one person who may answer it. It does not go through `runDesk`, whose
guard against an agent settling another session's decision stays. When the decision was resolved
elsewhere while the dialog was open, the store update matches no row, and `/desk` says so.

## Footer and notices

Each watcher tick, when the session has a UI, computes `formatFooter`:
`! <n> to decide (<asker roles>, <e> external) · <k> overdue · /desk or alt+k · <m> blocked ·
<s> stalled · replied: <names> · your turn: <roles> · <n> snoozed` (a session stopped for the user: its turn ended, or its question dialog is open). External askers are counted, never named: their tag is not a role. The way in
(`/desk or alt+k`) shows while something waits to be decided, right after the counts, since
a narrow terminal cuts the footer's end, and after `replied:` when there are unread replies and
nothing is open. With a TUI theme the parts
are coloured (to decide and blocked `warning`, overdue `error`, the rest `muted`/`dim`). An
answer given with `/desk` updates this process's footer at once. `overdue` counts
open decisions whose `dueAt` is before now; `blocked` counts workstreams with status `blocked`;
`stalled` (muted) counts active workstreams that are stale or have no session left.
Each of these parts is omitted when zero. `your turn` lists the other live sessions that are `idle` (their
turn ended, so they wait for the user) or `waiting` (a question dialog is open). A `new` session
(no turn ended yet) is not in the list. This session is not in the list, nor one already named
under `to decide` (it waits on that answer; one folded into its `+N` still shows here). The way in is left out while the board is open here, and so is a notice's closing
way in (`Answer it with …`, `Answer them with …`, `See it with …`; `withoutWayIn`). At most four roles are
shown, then `+N`. When nothing waits, `formatFooter` returns `desk · clear` instead of `undefined`,
so the footer status line keeps its height and the bottom dock does not jump. It calls
`ui.setStatus("desk", …)` only when the text changes, and clears it on shutdown. The tick reads
the desk each time, so another process's writes show on the next tick.

The bell: in the TUI (`ctx.mode === "tui"`) the watcher gets a `bell` callback that writes BEL to
stdout. For the decisions it sees for the first time in a tick (its own included), it calls
`claimBell` with the newest `createdAt`; the one process whose claim moves the mark rings, so a
new decision flags one tmux window, not all. The decisions open when a process starts are seen,
so a restart rings for nothing. `/desk bell off` sets the `quiet` mark and silences every
session; `/desk bell on` clears it.

Notices are per process. The first successful load puts every open decision in a `seen` set, and
every overdue one in `overdueSeen`; after that, each new decision another session raised is
announced once with `ui.notify` (`New decision #4 from the "api" session: …`), and each decision
that turns overdue once more. More than `NOTICE_BURST` new, or overdue, decisions in one tick
become one summary notice. The store does not claim notices, so every running session tells
its own user.

A desk that cannot be opened stays silent, except in one case: its schema is newer than this
code (`schemaTooNew` from `mono-desk-store`). Then the footer and answer delivery stop until the
extension is updated. Thus the watcher tick, the dialog copy and the session events call
`watcher.noteOpenError` (`openDeskOrUndefined(ctx)` in `index.ts`). It shows one `warning` per
process, from `formatSchemaTooNewNotice`. The text says to update the extension and reload Pi.
When a backup exists, it also gives the rollback steps of ADR-0019 and names the backup. The flag is module state, not watcher state, because each `session_start`
makes a new watcher; `__resetDesk` clears it. It is set only after a notice was shown, so a
session with no UI does not use it up. A locked or broken file stays silent: the next tick
tries again.

## Presence

`session_start` starts presence for a session with an id and a UI. A headless run (`pi -p`) does
not show on the desk, and gets no wrap-up request. The watcher tick registers the session as `new`, or
as `idle` when the branch already holds an assistant message (a resume or `/reload`: a turn has
ended and it waits for the user), and then heartbeats. The title shows `new` as `idle`. `agent_start` / `agent_settled` set working / idle
at once; `session_shutdown` removes the
row. While an `ask_user_question` dialog is open (`tool_execution_start` to `tool_execution_end`,
matched by tool name and tracked by tool call id), the status is `waiting`; `agent_settled` clears
the open calls, so an aborted dialog does not stay `waiting`. The title,
`pi:<role> · <status>[ · ! <n> to decide][ · last · <relative>]`, goes through `ctx.ui.setTitle`;
Pi resets the title on some session events, so it is set again every `TITLE_REFRESH_MS`. The last-message
suffix comes from the latest user or assistant `message_end` timestamp (tool results and custom
messages do not move it), restored from the branch on `session_start` and `session_tree`. The
watcher tick updates the label whenever it changes and reasserts the same title at least every
`TITLE_REFRESH_MS` (30 s); messages without a timestamp leave no suffix. The role is `/desk role` (kept
for the process, across `/new`, `/resume` and `/reload`), then `$PI_DESK_ROLE`, the session name, the directory name — an
empty value counts as unset — normalized to `ROLE_PATTERN`. When another live session has that
role (case-insensitive, as workstream names), `uniqueRole` adds `-2`, `-3`, …, at register and at
`/desk role`. The first time a register gives a suffix, a notice (with a UI) says which role
this session has and how to name it (`/desk role <name>`), once per process for that role
(`/reload` and resume do not repeat it; a `/desk role` that gets a suffix says it itself). A heartbeat after a gap longer than `SESSION_STALE_MS` (a sleep) registers again: the
session keeps its role if no live session has it, else it gets a role from its base role again. Subagent children do not load this extension, so only the foreground session
reports. Every presence call swallows desk errors: presence never fails a turn.

## Wrap-up

`/desk wrap` confirms, then sets the desk's `wrap` mark. The watcher tick (`checkWrap`) sends a
`desk-wrap` message (`formatWrapPrompt`: track each open workstream this session tracks, by name
and at most `LIST_LIMIT`, else one named after the role; note uncommitted changes; list open
decisions) as a turn-scheduler request (`followUp`, key `wrap`) when the mark is newer than the
last one this watcher handled, which starts at the watcher's start: one request reaches every
running session once, and none started later. A message renderer folds it in the transcript to one line
(`WRAP_SUMMARY`, with the expand key) until the user expands it; the agent gets it whole.

## Rules
- **One connection per process.** `getDesk()` memoizes the open; a failed open is not cached, so
  the tool reports the error (for example `SQLITE_UNAVAILABLE`) on each call instead of once.
- **The watcher follows the foreground session.** `session_start` replaces it; a session without
  an id has none. Every `WATCH_INTERVAL_MS` it fetches the connection through `getDesk()` — so a
  desk that could not be opened at start, or one reopened after `/new`, is picked up — loads once
  the open decisions whose `source` is this session (decisions raised before a restart are
  covered), and its resolved decisions not yet delivered (answered while it was not running), and
  checks `PRAGMA data_version`. It matches on the session id only, never on the role. It leaves
  out a decision that a goal holds (`listGoalDecisionIds`): `mono-goal` polls that decision and
  marks it delivered, so its answer reaches the session once. The desk tool refuses an agent's
  `answer`, `revise` and `withdraw` of such a decision: only the user answers it, with `/desk`. When a
  watched decision is no longer open, it sends one `mono-desk-answer` message for each decision.
  Its id, and only its id (`{ decisions: [{ id }] }`, since `details` is saved in the
  session file), goes in `details` and in an
  in-flight set, so a tick does not send it again while the request waits or Pi holds the message.
  The tick inside `session_start` sends no message; the next tick does.
- **Each follow-up goes through the turn scheduler.** The watcher does not call `sendMessage` with
  `triggerTurn`. It calls `turnScheduler(pi, ctx).request({ source: "desk", key, message,
  deliverAs: "followUp" })` with the `ctx` of `session_start` (ADR-0025). The scheduler sends when
  the session is idle and no message is pending, one automatic turn for each settled run, and
  `desk` goes first. The key is one for each item: `answer:<id>`, `question:<id>`,
  `workstream:<lower-case name>` and `wrap`. Thus two answers never replace each other: two answers
  of one tick go as two turns, one after each settled run. A request again for an item that waits
  replaces it, so one item never waits two times. When its message enters the conversation, the
  watcher cancels its key, so a copy that a release asked for again is not sent. The 3 s poll
  (`WATCH_INTERVAL_MS`) that reads the desk does not change.
- **Delivered when it enters the conversation.** While the agent runs, the request waits in the
  turn scheduler. After a send, Pi can still hold the message, and Esc drops it. So the `message_end` of the `mono-desk-answer` message marks
  its decisions delivered (`watcher.onMessageEnd`) and stops watching them. `agent_settled`
  (`watcher.onSettled`) releases the in-flight items that the scheduler sent and that did not
  arrive, and the next tick asks for them again. An item whose request still waits in the
  scheduler (`pending()`) is not lost, and stays in flight. `agent_end` does not release: a
  retry, a compaction or a queued message can start another run after it. An idle session that
  does not take a sent message within `IN_FLIGHT_IDLE_TICKS` ticks (a run that cannot start, or a
  send that threw) also releases it. The release stays with the scheduler: the scheduler takes a
  request out of its queue when it sends, and it does not send again a message that Pi dropped or
  a send that threw. When the mark fails, the next tick tries the mark again; it does not send
  again.
- **Delivered at least once.** The store's `delivered_at` records that the asking session got the
  news. An agent's own answer or withdrawal counts as delivered when it is written; the follow-up
  marks the rest. So a restart with the same session id delivers a missed answer, and a delivered
  answer never comes again. The follow-up says that the decisions are closed, so the agent does not
  try to answer them with the tool.
- **Own writes do not wake the session.** `data_version` ignores this connection's commits, so
  `ask`, `answer`, `withdraw` and `/desk` set `dirty` to force the next check. The tool's `answer`
  / `withdraw` drop the id right after the write: the agent already knows. `/desk` keeps the id
  watched: when the user answers this session's own decision there, the agent does not know yet.
- **No session settles another's question.** `answer` and `withdraw` are refused for a decision
  another session raised: an injected agent could otherwise answer it and start a turn there with
  no user present. The user answers those with `/desk`. The model never sees session ids
  (`from: this session` / `the "api" session` / `an ended session`), so it cannot claim one. Any
  other source reads `external "<tag>"`, so a writer cannot pose as this session or a role by
  choosing its source.
- **One asker rule.** `render.ts` `describeAsker` resolves a Pi source through the store's live
  session query (`sessionForSource`, the same `SESSION_STALE_MS` freshness rule as `listSessions`)
  before anything else: this session's own source while live is `this session`, another live
  session is `the "<role>" session` in the tool and notices (its role in `/desk` and the footer),
  and a Pi source with no live session is `an ended session` on every surface, including this
  session's own source when its session row is stale or gone. A stale or crashed session is never
  described by its old role.
- **Text is data.** `render.ts` is the only module in mono-desk that passes desk text through
  `clean()` before the model or a terminal sees it; `get`, `list` and the follow-up carry
  `DATA_NOTE`, and they quote every field (question, options, context, requester, workstream,
  answer, workstream text) as JSON strings, so a `"` or a `·` in one cannot pose as another field,
  record or instruction. The follow-up calls a user answer "recorded as the user's, through
  /desk" and asks the agent to confirm an irreversible step with the user (see Limits). The
  `/desk` overview, which only the user reads, stays unquoted. The guidelines tell the model never to answer for the user.
- **Tests** call `__resetDesk(path)` (from `watcher.ts`) for a temp file; `test/setup.ts` resets
  it before each test and removes the default desk folder under the test HOME.

## Limits
- **Any process of the user can write the desk file.** Every agent runs as the same OS user, so
  an agent steered by injected text can bypass the tool and write the file with `node:sqlite`:
  set an answer with `answered_by = 'user'`, and the asking session is woken with it as the
  user's. The tool's guard covers the tool only. The follow-up therefore says "recorded as the
  user's" and tells the agent to confirm an irreversible or destructive step with the user in
  its session first. Values read back are checked again (roles, stored times), so such a write
  cannot put escape sequences into a title or the footer.
- `source` is free text for other store writers (such as a remote agent). A local process that
  writes the store directly with `source: "pi:<id>"` could place a decision on that session's
  watcher; it needs the id, which nothing shows to a model, and write access to your desk file.
- A decision another in-process session resolves through the store directly (not through this
  tool) is seen only on the next own write, because it shares the connection. Pi's subagents use
  the tool, so this does not arise today.
- Only the foreground session is watched. A detached or child session's decisions are reported to
  the foreground session only if they share its session id.
- Two sessions that start at the same moment can both take one role: each checks the live roles
  only at register and at `/desk role`.
- After `/new`, the new session has a new id and never gets the answers to the old session's
  decisions. The old session gets them if the user resumes it within the 30-day retention;
  `/desk` says that the asking session is not running.
- Delivery is at least once. If the process ends after the follow-up enters the conversation and
  before the mark is written, the answer is not marked delivered. The next start with that session
  id sends it again, and the agent gets the news two times.
- A role taken during a sleep is given up only on the next heartbeat or status change after it.
- A wrap request that Pi drops from its queue (for example on Esc), or whose send throws, is not
  sent again. Run `/desk wrap` again.
