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

For tmux, run `/desk setup` in Pi (or `node packages/mono-desk-store/bin/desk.mjs setup` from a
checkout). It links `desk`, adds a managed block to your tmux config after asking, and your status
line shows `! 2 to decide · 1 blocked`; `prefix + D` answers in a popup. Details:
[`docs/tmux.md`](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk-store/docs/tmux.md).

## What you get

- **One file for every session.** WAL mode and a busy timeout let several Pi sessions and agents
  write at once.
- **Two lists.** Decisions (question, options, source, requester, context, due date, workstream;
  decided by `user` or `agent`, or withdrawn) and workstreams (owner, status, next step, blocked on).
- **tmux in one step.** `desk setup` adds status-line badges, notices for new and overdue
  decisions, pane titles per role, and popups: `prefix + D` triage, `W` list, `S` jump, `N` open
  a new session by role.
- **No dependency.** It uses Node's built-in `node:sqlite` (Node 22.16 or newer; Pi needs 22.19).
- **Your data stays on your machine**, in a folder and file only you can read, and resolved
  decisions and done workstreams are securely deleted after 30 days.
- **Bounded, strict input.** Field lengths and the option count are capped, and due dates must be ISO-8601.

## Reference

- [`docs/architecture.md`](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk-store/docs/architecture.md) — the API, the schema rules and the limits.
- [`docs/tmux.md`](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk-store/docs/tmux.md) — the `desk` CLI and the tmux setup.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
