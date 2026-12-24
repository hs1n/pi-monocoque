# 02: The memory tool

**What to build:** A `@hs1n/mono-memory` Pi sibling that registers one `memory` tool over
`@hs1n/mono-memory-store`. Actions are `save`, `get`, `list`, `search` and `forget`. `save` and
`forget` are scoped to the calling session (`pi:<sessionId>`). Model-facing output cleans stored
text, carries the data note, hides session ids, and returns a `structuredContent` value matching an
`outputSchema`. Errors throw `MemoryError` so Pi reports a failed call.

**Blocked by:** 01: Local SQLite store for short-lived shared memory

**Status:** done

- [x] `packages/mono-memory/package.json` exists with name `@hs1n/mono-memory`, the root version, `pi.extensions: ["./index.ts"]`, `scripts: { "test": "vitest run" }`, dependency `@hs1n/mono-memory-store: "^<root version>"`, and peerDependencies `@earendil-works/pi-coding-agent: ">=1.8.0"`, `@earendil-works/pi-ai: ">=1.8.0"` and `typebox: "*"`.
- [x] `packages/mono-memory/vitest.config.ts` re-exports the root config, like `mono-desk` and `mono-desk-store`.
- [x] `schema.ts` exports `TOOL_NAME = "memory"`, `TOOL_LABEL`, `MEMORY_ACTIONS`, `MemoryAction`, and `MemoryParamsSchema` with action, kind, text, tags, workstream, ttlMs, id, query and limit fields using the `StringEnum` wrapper.
- [x] `memory.ts` exports the shared `getMemory`/`closeMemory` connection handling (failed opens are not cached), `__resetMemory(path?)`, `sourceFor(sessionId)`, `runMemory`, the formatting helpers, `DATA_NOTE`, `PROMPT_GUIDELINES` and `registerMemoryTool`.
- [x] `save` writes with `source: pi:<sessionId>` and returns the saved entry; it throws `MemoryError` without a session id or required fields.
- [x] `get` returns one unexpired entry; `list` filters by kind, workstream, tag and limit; `search` searches text and tag values; `forget` removes only an entry this session saved and throws `MemoryError` without a session id.
- [x] Session ids never appear in model-facing text, `details` or `structuredContent`: every action maps store records to a `MemoryView` whose `source` renders a matching `pi:` source as `this session`, another `pi:` source as `another Pi session`, and a non-`pi:` source through `clean()`.
- [x] All entry text shown to the model passes through `clean()`, and `get`/`list`/`search` results carry `DATA_NOTE`.
- [x] `save` and `forget` confirmations show only the id (plus kind and expiry for save), not stored text.
- [x] Success results return `{ content, details, structuredContent }` with `outputSchema` mirroring `MemoryDetails` (`{ action, entry?, entries? }`, entries are `MemoryView`s); absent optional keys are omitted.
- [x] The tool registration declares a `description`, `promptSnippet`, `promptGuidelines` and `annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }`.
- [x] Store and validation errors throw `MemoryError` (or a subclass) so Pi marks the call failed.
- [x] `index.ts` default export registers the tool and closes the connection on `session_shutdown`.
- [x] Tool tests under `packages/mono-memory/` cover every action, error throws, session-id hiding in text and `details` and `structuredContent`, `clean()` plus `DATA_NOTE`, expiry, registration metadata, `structuredContent`/`outputSchema` shape, and `__resetMemory` isolation.
- [x] `test/setup.ts` `beforeEach` calls the memory reset hook and removes the default `~/.local/share/mono-memory` folder under the temp HOME.
- [x] `npm run check` and the memory tests pass.

## Comments

**Outcome.** Implemented in `packages/mono-memory/` and wired into `test/setup.ts`. The schema adds the optional `tag` parameter so `list` can filter by tag. Verified with `npx vitest run packages/mono-memory packages/mono-memory-store` (33 tests passed), `npm run check`, `npm run versions:check` and `npm test` (123 files / 2474 tests).
