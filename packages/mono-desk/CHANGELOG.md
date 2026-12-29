# Changelog

All notable changes to `@hs1n/mono-desk` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Workstreams you can follow and act on.** Each workstream shows the live session that tracks it (or `no session` once it is gone), how many open decisions name it, and `(stale)` when it is active but untracked for two hours; the footer counts these as `N stalled`. A decision an agent raises without a workstream goes under the one its session tracks. On the board's Workstreams tab, `n` sets the next step, `b` what it waits on (`-` clears either; an empty field cancels), `d` marks it done, and Enter jumps to its first decision. Under the sessions, the overview lists what changed since your last `/desk wrap` (or in the last day). `c` asks the session that tracks a workstream a question; that session is also told of your edits to it, and its reply (`track` with `reply`) shows on the workstream's row and in the change log, with a notice in the other sessions and `replied: api` in their footer until you open `/desk`, which then opens on that workstream; the `c` prompt shows the session's last reply. The selected workstream row wraps instead of being cut. A session with no turn yet reads `ready`, not `starting`. When an agent records a workstream as blocked on you, it is told to raise a decision instead, since only decisions reach you.
- **Question dialogs on the desk.** When an agent opens an `ask_user_question` dialog in the TUI, each of its questions is also put on the desk, with "its agent waits in a question dialog" (the session is marked `waiting`). Answer them from `/desk` in any session: once all are answered (and the 10-second undo has passed), the dialog closes with those answers, and the agent is told they came from the desk. Answering in the dialog itself, or the run ending, removes the copies. Until now these questions, which are most of what an agent needs from you, never reached the desk. A dialog is copied only when the tool says it can take an answer (its prompt event's `answerable`), only answers you gave through `/desk` are sent, and the copies count as delivered only once the tool confirms it took them; otherwise they are removed and the asking session says to answer there. When the desk has no room for a dialog's questions, that session says so too. Copies left by a dialog that is gone (Pi was killed) are deleted when the session starts again.
- **Key hints that match the decision.** The board's hint line shows `1-N answer` with the real option count (none without options), `e context` only when there is context, `c ask back` only when it works, and `s wake` for a snoozed decision.
- **Safer answers.** A choice on a decision the asker revised while you chose (on the board, or in an RPC host's dialogs) is not recorded: `/desk` says it changed and shows it again, so an option number never lands on a different option. RPC hosts also get ask back and snooze. An agent cannot answer or revise a desk copy of its own question dialog.
- **Stopped agents first.** A decision whose asking session is running but stopped (`idle`, or `waiting` on a dialog) sorts right after the overdue ones, with an `idle` mark on its row and "its agent is stopped, waiting" in the detail: answering it unblocks an agent.
- **Snooze till tomorrow.** `S` puts a decision off until 09:00 the next day; `s` is still one hour, and either brings a snoozed one back.
- **Mouse.** In Pi's fullscreen mode (its default), click a tab, a row (again, or a double click, opens its choices), or a choice to pick it; the wheel moves the selection. Every action keeps its key.
- **Ask back.** `c` on the board sends your question about a decision to the session that asked it, as a follow-up that starts a turn there (sent again if it is dropped, like an answer). The decision stays open; the board shows `You asked …: "…". Waiting for <asker> to revise it.` The agent replies with the new `revise` action, changing the context, question, options or recommendation; the board then says `revised just now`, and other sessions show one notice. Only a running Pi session can be asked back.
- **Recommended option.** `ask` takes `recommended`, the option the agent would pick (it says why in the context). The board marks it `★ recommended` and starts the choices on it, so agreeing is Enter twice.
- **Snooze.** `s` on the board puts a decision off for an hour, or brings it back. A snoozed decision stays open but leaves the footer count, sinks to the end of the list, and gets no overdue notice; the footer shows `N snoozed`. When the hour is up, one notice says it is back.
- **Undo.** After an answer or a withdrawal the board shows `u undo` with a countdown. For 10 seconds `u` reopens the decision, and the asking agent never hears about it: its answer is delivered once the window has passed. The notice after an answer says when the session gets it.
- **Today tab.** The board's second tab lists what was decided since midnight, the answer, who asked, when, and whether you or the agent resolved it; `u` undoes a row still in its window.
- **The bell.** A new decision rings the terminal bell once, in one session, so tmux flags that window and a terminal badges it. `/desk bell off` quiets every session, `/desk bell on` turns it back on.
- The board closes by itself after the last answer only once it can no longer be undone, and not while you look at another tab.

- **The board, finished for small screens and the last answer.**
  - The board closes after the last answer, saying the desk is clear, instead of leaving an empty board to dismiss.
  - The key hints fit the terminal, most-used first. When some do not fit, `?` lists them all.
  - The decision header wraps instead of being cut.
  - The footer puts `/desk or alt+k` right after the counts, so a narrow terminal cuts the waiting list, not the way in.
  - New and overdue notices name `alt+k` too, and an external asker as `<name> (external)`, as the list does.
  - Typing an answer shows the question in the prompt.

- **The desk board.** In the TUI, `/desk` and `alt+k` open one screen: the open decisions on top, the selected one below with its context and numbered choices, and `Tab` for workstreams and sessions. `1`–`9` answer at once, `t` types, `w` withdraws, `e` shows long context. It stays open after an answer and updates live while open. RPC hosts keep the dialogs.
- **Easier to use from the first look.**
  - `alt+k` opens the desk, like `/desk`, and the footer names both while something waits.
  - The footer is coloured: decisions and blocked work in the warning colour, overdue in red. It updates the moment you answer, and counts external askers.
  - `/desk` puts overdue decisions first, shows how long each has waited, names an external asker as `<name> (external)`, and counts the overdue in its title.
  - A decision's detail says `just now`, marks an overdue due time, and drops a requester that repeats the asker.
  - The overview shows session states in words (`your turn`, `asking you`), relative times, and correct plurals.
  - A brand-new desk explains what it is for instead of showing empty tables.

- **Structured results.** The `desk` tool declares `outputSchema` and returns matching `structuredContent` on every successful result: the same cleaned, labelled view the text gives, with absent optional keys omitted.
- **First release.** The `desk` tool, on the shared local desk of `@hs1n/mono-desk-store`: `ask` raises a decision for the user (tagged with the session), `answer` records an answer the user gave in the conversation (marked as recorded by an agent), `withdraw` closes a decision the same session raised, `get` and `list` read the desk (marked as data, control characters removed), `track` creates or updates a workstream. A watcher checks the desk every 3 seconds and, when the user answers or withdraws a decision the foreground session raised — with `/desk` in any session — sends one follow-up that starts the next turn. An answer given while the asking session did not run is delivered once when that session (same id) starts again. The guidelines tell the model to use `desk ask` when it can keep working, and `ask_user_question` when it cannot.
- **Guards against cross-session answers.** `answer` and `withdraw` work only on decisions the calling session raised, so an agent in one session cannot settle another's question and start a turn there. The model sees `from: this session` / `the "<role>" session` / `an ended session`, never a session id. `list` shows at most 30 decisions and 30 workstreams. The follow-up carries the data note and quotes questions and answers as JSON strings. The watcher opens the desk on each tick, so a desk that could not be opened at session start is picked up later.
- **`/desk` command.** `/desk` lists the open decisions with Pi's own dialogs: choose one to see its question, context, asker and age, then pick an option, type an answer, or withdraw it, as the user. It says when the decision was resolved elsewhere, and when the asking session is not running. The last entry shows each workstream's status, next step, blocker and date, and the live sessions.
- **Footer and notices.** The footer shows `! N to decide (roles) · K overdue · M blocked · waiting: roles`: the open decisions, who asked, overdue count, blocked workstreams, and the other live sessions whose turn ended or whose question dialog is open. Parts with a zero count are omitted; with nothing waiting the footer shows `desk · clear` so the footer keeps its height. A new decision from another session, and one that turns overdue, shows a notice once per session.
- **Presence.** The foreground session registers on the desk with its role and working/idle status, heartbeats, and titles its terminal `pi:<role> · <status>[ · ! N to decide][ · last · <relative>]`. While an `ask_user_question` dialog is open, the status is `waiting`. `/desk role <name>` names it (else `PI_DESK_ROLE`, the session name, the directory); a role another live session has gets a suffix (`api-2`). `/desk` lists the sessions, and the tool names other sessions by role, never by id.
- **Retention.** Each session start prunes closed decisions and done workstreams older than 30 days from the desk.
- **Wrap-up.** `/desk wrap` (after confirming) asks every running session, through the desk, to record its workstream with `track`, note uncommitted changes and list its open decisions; sessions started later are not asked.

### Changed

- **Answer watcher module.** The watcher state, tick loop, follow-up send and retry, wrap-up request handling, footer and notices now live in `watcher.ts` behind a small lifecycle interface (`start`, `stop`, `watchDecision`, `unwatchDecision`, `resolveAsUser`, `onMessageEnd`, `onSettled`). `desk.ts` keeps the tool and connection and re-exports `DATA_NOTE`, `LIST_LIMIT` and `sourceFor`; rendering lives in `render.ts`. `index.ts`, `command.ts` and the tests use the watcher interface. No behaviour change.
- **The README is a front page.** It follows `docs/readme-standard.md`: a short Quick start with a key table, and seven one-sentence bullets; the details are in `docs/architecture.md`.
- **One presenter module.** `render.ts` now owns display safety and formatting for every desk surface — tool results, `/desk` list/detail/overview, watcher notices, footer and follow-up/wrap prompts. `clean()` from `@hs1n/mono-store-kit` is imported there only; `noticeQuestion` uses `cut` as the one truncation path, and the decision record and `/desk` detail share one metadata formatter. Notice, footer and dialog wording is otherwise unchanged; stale askers now show `an ended session` on every surface (see Fixed).

### Fixed

- **Today rows stay within the board.** A long question on a row that was not selected ran past the screen edge; it is now cut first, so the answer, the time and the undo key stay visible.
- **Due dates and update days are shown in local time.** A date-only due was stored as the end of that local day but printed in UTC, so a user west of UTC saw the next day; `/desk` now shows `2026-03-01` or `2026-03-01 09:05` in local time.
- **A session goes idle when its run settles, not on `agent_end`.** A retry, a compaction or a queued follow-up can still run after `agent_end`; meanwhile other sessions listed it as waiting for the user.
- **The session file keeps only answer ids.** A `mono-desk-answer` message's `details` held the raw decision records, with other sessions' ids and uncleaned text; it now holds only `{ id }` per decision.
- **A resumed session waits for the user.** A session whose branch already holds an assistant reply (a resume or `/reload`) starts `idle`, not `new`, so other sessions' footers list it under `waiting:` at once.
- **Codemode gets the cleaned view.** `structuredContent` no longer mirrors the raw `details`: its text is cleaned, the asker is `from` (no `source`, so no session id), and it carries `note`. `outputSchema` changed to match.
- **External sources cannot pose as a session.** A non-Pi source reads `external "<tag>"`, and `get`/`list` quote every field as a JSON string.
- **A forged answer is not acted on blindly.** The follow-up calls a user answer "recorded as the user's, through /desk" and asks the agent to confirm an irreversible step with the user first; the Limits note that any process of the user can write the desk file.
- **Bursts are one notice.** More than two new (or newly overdue) decisions in one tick give one summary notice.
- **Stale askers are ended everywhere.** `describeAsker` uses the store's live-session query (`sessionForSource`, with the same `SESSION_STALE_MS` freshness as `listSessions`), so a decision from a stale or crashed session shows `an ended session` in the tool, `/desk` and notices instead of its old role.
