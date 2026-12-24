# @hs1n/mono-memory-store

Local SQLite store for short-lived shared working memory, internal to
[`pi-monocoque`](https://github.com/hs1n/pi-monocoque): a library for Pi extensions and local
agents, not a Pi extension; it registers no tool or command.

## What it provides

One SQLite file at `$XDG_DATA_HOME/mono-memory/memory.db` (else
`~/.local/share/mono-memory/memory.db`), with WAL mode, a 5-second busy timeout and `0700`/`0600`
permissions. Each entry has a `kind` (`finding`, `gotcha`, `outcome`, `pointer`), `text` (at most
2000 characters), `source`, optional `tags` (at most 8, 64 characters each), optional `workstream`,
`createdAt` and `expiresAt`. Entries expire after 48 hours by default; `ttlMs` may request from
1 ms up to 7 days. The store holds at most 1000 entries and prunes expired and excess rows.
`openMemory()` returns a `MemoryStore` with `save`, `getEntry`, `listEntries`, `searchEntries`,
`forgetEntry(id, source)`, `deleteEntry(id)`, `clear()`, `prune`, `now`, `dataVersion` and `close`.
`forgetEntry` deletes only an entry written by that source, so one session cannot forget
another's entry. `deleteEntry` and `clear` are user-facing methods for the `/memory` command:
they ignore source and expiry and return or report the deleted count. Validation is strict and
bounded, and errors throw `MemoryError`.

## Used by

- [`mono-memory`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-memory) — the `memory` tool and `/memory` command.
- External local agents through the same TypeScript API.

## Conventions

- Node built-ins only: `node:sqlite` is loaded on demand through `loadSqlite`, and a missing
  module becomes `SQLITE_UNAVAILABLE` naming this package.
- Schema changes are migrations (`PRAGMA user_version`); never edit an applied migration.
- `clean()` and `loadSqlite` are copied from `mono-desk-store`, not shared.
