# @hs1n/mono-desk-store

A local SQLite store for the decisions that wait for you and the workstreams you track, shared by
every [Pi Agent](https://github.com/badlogic/pi-mono) session on your machine. It is a library
for the extensions in this repo, not a Pi extension: installing it adds no Pi tool or command.
It also ships `desk`, a small CLI that puts the desk in your tmux status line and a triage popup.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 13-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

## Quick start

```ts
import { openDesk } from "@hs1n/mono-desk-store";

const desk = await openDesk(); // ~/.local/share/mono-desk/desk.db
const d = desk.addDecision({ question: "Postgres or SQLite?", options: ["Postgres", "SQLite"], source: "a2a:alice" });
desk.answerDecision(d.id, "Postgres", "user");
desk.upsertWorkstream("api", { status: "blocked", blockedOn: "Bob's review" });
desk.close();
```

The `desk` CLI (`bin/desk.mjs`) shows the desk in a terminal: `desk status --tmux` prints
`! 2 to decide · 1 blocked` for a status line, and `desk triage` answers. The tmux wiring is being
redesigned. Details:
[`docs/tmux.md`](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk-store/docs/tmux.md).

## What you get

- **One file for every session.** WAL mode and a busy timeout let several Pi sessions and agents
  write at once.
- **Two lists.** Decisions (question, options, source, requester, context, due date, workstream;
  decided or withdrawn by `user` or `agent`) and workstreams (owner, status, next step, blocked on).
- **A CLI for the terminal.** `desk` gives status-line badges, notices for new and overdue
  decisions, triage, a list that redraws on change, jump to a session, and open a new session by
  role.
- **No dependency.** It uses Node's built-in `node:sqlite` (Node 22.16 or newer; Pi needs 22.19).
- **Your data stays on your machine**, in a folder and file only you can read, and resolved
  decisions and done workstreams are securely deleted after 30 days.
- **Bounded, strict input.** Field lengths and the option count are capped, and due dates must be ISO-8601.

## Reference

- [`docs/architecture.md`](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk-store/docs/architecture.md) — the API, the schema rules and the limits.
- [`docs/tmux.md`](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk-store/docs/tmux.md) — the `desk` CLI.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
