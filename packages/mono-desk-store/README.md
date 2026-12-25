# @hs1n/mono-desk-store

A local SQLite store for the decisions that wait for you and the workstreams you track, shared by
every [Pi Agent](https://github.com/badlogic/pi-mono) session on your machine. It is a library
for the extensions in this repo, not a Pi extension: installing it adds no Pi tool or command.
You see and answer the desk with `/desk` from
[`mono-desk`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-desk).

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 19-package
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
  decided or withdrawn by `user` or `agent`) and workstreams (owner, status, next step, blocked on).
- **Answers reach the asker once.** Each resolved decision records when its asking session got
  the news, so a session that was not running gets a missed answer when it starts again.
- **No third-party dependency.** It uses Node's built-in `node:sqlite` (Node 22.16 or newer; Pi needs
  22.19); shared SQLite bootstrap comes from `@hs1n/mono-store-kit`.
- **Your data stays on your machine**, in a folder and file only you can read, and resolved
  decisions and done workstreams are securely deleted after 30 days.
- **Bounded, strict input.** Field lengths and the option count are capped, and due dates must be ISO-8601.

## Reference

- [`docs/architecture.md`](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk-store/docs/architecture.md) — the API, the schema rules and the limits.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
