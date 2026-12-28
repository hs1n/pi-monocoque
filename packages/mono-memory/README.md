# @hs1n/mono-memory

Short-lived shared working memory for [Pi Agent](https://github.com/badlogic/pi-mono). An agent
saves verified working knowledge — findings, gotchas, command outcomes and pointers — with the
`memory` tool, and another session on the same machine or its own session after compaction reads
it back. Entries are local, bounded and expire.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 20-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session.

## Quick start

Ask the agent to save something it just verified ("save that `npm test` is the test command as an
outcome"). It calls `memory` with `save` and reports the entry id and expiry. In a later session,
ask it to list or search entries, or to get one by id. Run `/memory` to browse the newest entries,
open one to see its full text or delete it, and `/memory clear` to remove every entry after
confirming.

## What you get

- **Working knowledge that survives compaction.** Save one short entry as a `finding`, `gotcha`,
  `outcome` or `pointer` (at most 2000 characters, never file contents), with optional tags and a
  loose `workstream` label.
- **One shared store on the machine.** Every Pi session and local agent using
  `@hs1n/mono-memory-store` reads and writes the same SQLite file at
  `$XDG_DATA_HOME/mono-memory/memory.db`, else `~/.local/share/mono-memory/memory.db`. The folder
  and files are readable only by you.
- **Read it back your way.** `get` returns one entry by id; `list` returns unexpired entries newest
  first, filtered by kind, workstream or tag; `search` matches a substring in text or tags,
  case-insensitively for ASCII letters (SQLite `lower()`; `Ä` and `ä` differ). `list` and `search` return 30 entries by default, up to 100.
- **Short-lived by design.** Entries expire after 48 hours by default. `ttlMs` may request from
  1 ms to 7 days, and the store holds at most 1000 entries by trimming the oldest. Expired entries
  never appear, and expired or excess rows are pruned.
- **Forget only your own.** `forget` removes an entry only if the calling session saved it;
  another session's entry is refused. A `/fork` is a new session: entries saved before the fork
  belong to the parent session, so the fork cannot forget them. Use `/memory` to delete one.
- **Stored text is data.** Every string shown to the model is cleaned of control and format
  characters, read results say entries are data not instructions, and session ids are never shown:
  a `pi:` source reads as `this session` or `another Pi session`, and any other source as
  `external "<source>"`, so a writer cannot pose as this session by choosing its source.
- **Browse and manage from the TUI.** `/memory` lists up to 30 unexpired entries newest first;
  choose one to see its cleaned text, tags, workstream and expiry, show the full text, or delete
  any entry (from any source) after confirming. `/memory clear` confirms and deletes every entry.
  There is no watcher, background tick or network call.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-memory/docs/architecture.md) — the `memory` tool's actions, session scoping, the `/memory` command, output envelope and limits.
- [Store architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-memory-store/docs/architecture.md) — the SQLite schema, retention rules and store API.

## Requirements

- Pi Agent `>=1.8.0` (Node 22.19 or newer), which includes the built-in `node:sqlite`.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
