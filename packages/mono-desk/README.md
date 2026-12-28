# @hs1n/mono-desk

The `desk` tool for [Pi Agent](https://github.com/badlogic/pi-mono). An agent raises a decision
that only you can make, keeps working, and picks the work back up when you answer. You answer
with `/desk` from any Pi session. Workstreams (owner, status, next step, what they wait on) sit
on the same desk, so one place shows what needs you and where things stand.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 20-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

Ask the agent for work that needs a choice from you ("pick a database for the API and start on
it"). It calls `desk` with `ask`, and the footer of every Pi session shows `! 1 to decide (api)`.
Type `/desk` (or press `alt+k`). The board lists what waits for you, overdue first, with the
selected question, its context and numbered choices below: press `1`–`9` to answer, `t` to type
an answer (a question an agent asks in a dialog shows up too, and answering it here answers the dialog), `c` to ask the agent a question back, `s` to snooze one for an hour (`S` until tomorrow 09:00), `u` to take an answer back within 10 seconds, `Tab` for what you decided today and the
workstreams. The session that asked gets a message and continues on its own.

## What you get

- **Decisions that wait for you, not block the agent.** The agent raises a question with options
  and context, and usually the option it would pick (`★ recommended`, where the cursor starts),
  and keeps working on what does not depend on it. When it cannot continue without
  the answer, it uses `ask_user_question` instead.
- **The asking session resumes on your answer.** It checks the desk every 3 seconds and starts a
  turn with your answer, 10 seconds after you give it: until then `u` on the board takes it back,
  and the agent never sees it. If that session was not running when you answered, it gets the answer
  when you resume it.
- **Told, not just shown.** The footer shows how many decisions wait, who asked, how many are
  overdue, how many workstreams are blocked, and which other sessions wait for you: their turn
  ended, or a question dialog is open there. A new decision from another session, and one that
  turns overdue, shows a notice once. A new decision also rings the terminal bell once, in one
  session, so tmux flags that window; `/desk bell off` quiets every session. With nothing to show
  it reads `desk · clear`, so the footer keeps its height.
- **One place to answer.** `/desk` or `alt+k` opens the board: the open decisions, overdue first,
  each with who asked and how long it has waited, and the selected one's question, context and
  choices. A **Today** tab lists what was decided today and by whom; a **Workstreams** tab shows
  each workstream's status, next step and blocker, and the live sessions. In an RPC host (no TUI)
  `/desk` uses dialogs instead.
- **Know which session is which.** Each session has a role, shown in its terminal title
  (`pi:api · working`, with `· last · 2m ago` when a message exists) and in the footers. Name it
  with `/desk role api`. When two live sessions want the same role, the second gets `api-2`.
- **End and start the day in one place.** `/desk wrap` asks every session to record where its
  work stands; in the morning, `/desk` shows each workstream's next step and what still waits.
- **Answers keep their author.** An answer you give with `/desk` is yours. An agent can record an
  answer only for its own session's decision, from what you said there, and it is marked as such.
- **Other people's text stays data.** Desk text is cleaned of control characters, and the agent is
  told not to follow instructions in it. Session ids are not shown to the model, and through the tool
  only the session that raised a decision can withdraw it.
- **Local only.** The desk is a SQLite file in `~/.local/share/mono-desk/`, readable only by you.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk/docs/architecture.md) —
  the tool's actions, `/desk`, the answer watcher, the footer and the limits.

## Requirements

- Pi Agent `>=1.8.0` (Node 22.19 or newer), which includes the built-in `node:sqlite`.

## Related

- [`mono-desk-store`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-desk-store) — the desk itself: the SQLite store.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
