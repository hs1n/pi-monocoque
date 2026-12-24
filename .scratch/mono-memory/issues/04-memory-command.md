# 04: The `/memory` command for browsing, deleting and clearing entries

**What to build:** A dialog-based `/memory` command in `mono-memory` so the user can see the shared
entries from inside Pi. `/memory` lists unexpired entries newest first, selecting one shows its full
detail, delete asks for confirmation, and `/memory clear` confirms and deletes every entry. The user
may delete an entry from any source; the agent-facing `memory` tool keeps its source-scoped `forget`
rule. Add the store methods `deleteEntry(id)` and `clear()` that the command uses.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `MemoryStore.deleteEntry(id)` deletes the row by id regardless of source or expiry, throws `MemoryError` when no row matched, and runs a best-effort WAL checkpoint when it deleted a row.
- [x] `MemoryStore.clear()` deletes every entry, returns the number deleted, and runs a best-effort WAL checkpoint when it deleted rows.
- [x] `store.test.ts` covers `deleteEntry` (including another source's entry, missing id, and deleted text absent from the database/WAL files) and `clear` (count, empty store, checkpoint).
- [x] `command.ts` exports `COMMAND_NAME = "memory"`, `registerMemoryCommand(pi)`, the list/detail/delete/clear helpers and labels; `index.ts` calls `registerMemoryCommand(pi)` in addition to `registerMemoryTool(pi)`.
- [x] `/memory` lists up to `DEFAULT_LIMIT` unexpired entries newest first in `ui.select`, with labels showing `#id [kind]`, cleaned text cut to 70 characters and the described source; an empty store notifies `No memory entries.` and opens no dialog.
- [x] Selecting an entry opens a `ui.select` whose first title line has no entry text (`Entry #<id> · <kind> · from <source> · <age> ago`), showing the cleaned text cut to 600 characters, a `Show the full text` option when longer, tags/workstream/expires metadata, and `Delete` / `Back` options.
- [x] `Delete` confirms with `ui.confirm` and calls `deleteEntry(id)`; it deletes entries from any source and notifies, while a missing or expired entry warns and returns to the list without throwing.
- [x] `/memory clear` confirms with `ui.confirm` and calls `clear()`; it notifies the number deleted, and cancel leaves entries untouched.
- [x] Unknown arguments notify `usage: /memory, /memory clear`; argument completions offer `clear`; no UI returns without notifying; errors notify `memory: <message>`.
- [x] All displayed strings pass through `clean()` and no `pi:<sessionId>` appears in any label, title or notification; the TUI shows no model-facing data note.
- [x] `command.test.ts` covers listing, detail/full text, cleaning and session-id hiding, delete confirm/cancel and cross-source delete, missing/expired warning, clear confirm/cancel, usage/completions, error notification and no-UI path.
- [x] `packages/mono-memory/README.md`, both package `docs/architecture.md` files, both `CHANGELOG.md` files, the root `README.md` row and the spec are updated for the command and the new store methods.
- [x] `npm run check`, `npm run check:decision-codes`, `npm run versions:check` and `npm test` pass.

## Comments

**Outcome.** Implemented `deleteEntry`/`clear` in `@hs1n/mono-memory-store` and the `/memory`, `/memory clear` dialogs in `@hs1n/mono-memory` (`command.ts`), with store/command tests and updated docs. Verified with `npx vitest run packages/mono-memory packages/mono-memory-store` (53 tests), `npx tsc --noEmit -p tsconfig.base.json`, `npm run check`, `npm run check:decision-codes`, `npm run versions:check` and `npm test` (124 files / 2508 tests).
