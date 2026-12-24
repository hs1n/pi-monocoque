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

Restart Pi, or run `/reload` in a running session. For the tmux side, link the `desk` CLI and add
two lines to `~/.tmux.conf`: see
[`mono-desk-store/docs/tmux.md`](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk-store/docs/tmux.md).

## Quick start

Ask the agent for work that needs a choice from you ("pick a database for the API and start on
it"). It calls `desk` with `ask`, and your tmux status line shows `! 1 to decide`. Press
`prefix + D`, answer, and the session that asked gets a message and continues on its own.

## What you get

- **Decisions that wait for you, not block the agent.** The agent raises a question with options
  and context, and keeps working on what does not depend on it.
- **The asking session resumes on your answer.** It checks the desk every 3 seconds and starts a
  turn with your answer, wherever you gave it.
- **Workstreams in the same place.** `track` keeps status, next step, owner and blocker current.
- **Answers keep their author.** An answer you give on the desk is yours; one an agent records from
  the conversation is marked as passed on by an agent.
- **Other people's text stays data.** Desk text is cleaned of control characters, and the agent is
  told not to follow instructions in it. Only the session that raised a decision can withdraw it.
- **Local only.** The desk is a SQLite file in `~/.local/share/mono-desk/`, readable only by you.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk/docs/architecture.md) —
  the tool's actions, the answer watcher and its limits.

## Requirements

- Pi Agent `>=1.8.0` on Node 22.19 or newer (for the built-in `node:sqlite`).

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
