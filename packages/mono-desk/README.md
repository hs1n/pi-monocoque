# @hs1n/mono-desk

The `desk` tool for [Pi Agent](https://github.com/badlogic/pi-mono). An agent raises a decision
that only you can make, keeps working, and picks the work back up when you answer — from your
tmux status line, a popup, or any other Pi session. Workstreams (owner, status, next step, what
they wait on) sit on the same desk, so one place shows what needs you and where things stand.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 13-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

Ask the agent for work that needs a choice from you ("pick a database for the API and start on
it"). It calls `desk` with `ask`, and your tmux status line shows `! 1 to decide`. Press
`prefix + D`, answer, and the session that asked gets a message and continues on its own.

For the tmux side, run `/desk setup` once: it links the `desk` CLI and adds a managed block to your
tmux config, after showing the change and asking. `/desk` alone shows the desk. See
[`mono-desk-store/docs/tmux.md`](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk-store/docs/tmux.md).

## What you get

- **Decisions that wait for you, not block the agent.** The agent raises a question with options
  and context, and keeps working on what does not depend on it.
- **The asking session resumes on your answer.** It checks the desk every 3 seconds and starts a
  turn with your answer, wherever you gave it.
- **One-command tmux setup.** `/desk setup` wires the status line and popups, never overrides
  your own tmux settings, and `/desk setup remove` undoes it.
- **Know which session is which.** Each session titles its tmux pane `pi:api · working`, bold
  yellow when it waits on you; `prefix + S` jumps to any session by number or role, and triage's
  `g` jumps to the one that asked. Name a session with `/desk role api`, or start one with
  `prefix + N` (`api ~/work/api`), which opens a tmux window with the role set.
- **End and start the day in one place.** `/desk wrap` asks every session to record where its
  work stands; `prefix + B` in the morning shows what arrived overnight, what was answered, and each
  workstream's next step.
- **Told, not just shown.** A new decision, and one that turns overdue, flashes in every tmux
  client's status line once, with who asked and the question; never the context.
- **Workstreams in the same place.** `track` keeps status, next step, owner and blocker current.
- **Answers keep their author.** An answer you give on the desk is yours. An agent can record an
  answer only for its own session's decision, from what you said there, and it is marked as such.
- **Other people's text stays data.** Desk text is cleaned of control characters, and the agent is
  told not to follow instructions in it. Session ids are not shown to the model, and through the tool
  only the session that raised a decision can withdraw it.
- **Local only.** The desk is a SQLite file in `~/.local/share/mono-desk/`, readable only by you.

## Related

- [`mono-desk-store`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-desk-store) — the desk itself and the `desk` CLI for tmux.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk/docs/architecture.md) —
  the tool's actions, the answer watcher and its limits.

## Requirements

- Pi Agent `>=1.8.0` (Node 22.19 or newer), which includes the built-in `node:sqlite`.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
