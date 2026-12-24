# @hs1n/mono-desk-store

A local SQLite store for the decisions that wait for you and the workstreams you track, shared by
every [Pi Agent](https://github.com/badlogic/pi-mono) session on your machine. It is a library
for the extensions in this repo, not a Pi extension: installing it adds no tool or command.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 12-package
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

## What you get

- **One file for every session.** WAL mode and a busy timeout let several Pi sessions and agents
  write at once.
- **Two lists.** Decisions (question, options, source, requester, context, due date, workstream;
  decided by `user` or `agent`, or withdrawn) and workstreams (owner, status, next step, blocked on).
- **No dependency.** It uses Node's built-in `node:sqlite` (Node 22.13 or newer).
- **Your data stays on your machine**, in a folder only you can read.

## Reference

- [`docs/architecture.md`](./docs/architecture.md) — the API, the schema rules and the limits.

## License

MIT. See [LICENSE](../../LICENSE).
