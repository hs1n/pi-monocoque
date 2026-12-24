# API reference

Every export of `@hs1n/rpiv-test-utils`, grouped by module. `index.ts` re-exports all five
modules, so everything below is reachable from a single bare-name import:

```ts
import { createMockPi, makeTheme, stubFetch } from "@hs1n/rpiv-test-utils";
```

## `pi.ts` — Pi `ExtensionAPI` doubles

| Export | Signature |
| --- | --- |
| `createMockPi` | `(options?: CreateMockPiOptions) => { pi: ExtensionAPI; captured: CapturedPi }` |
| `createMockUI` | `(overrides?: Partial<ExtensionUIContext>) => MockUI` |
| `createMockSessionManager` | `(branch?: SessionEntry[], sessionId?: string, sessionName?: string) => { getBranch, getEntries, getLeafId, getSessionFile, getSessionId, getSessionName }` |
| `createMockModelRegistry` | `(models?: Model<Api>[]) => { find, getAvailable, getApiKeyAndHeaders }` |
| `createMockCtx` | `(opts?: MockCtxOptions) => ExtensionContext` |

Types: `CapturedShortcut`, `CapturedPi`, `MockPi`, `CreateMockPiOptions`, `MockUI`, `MockCtxOptions`.

### What `createMockPi` captures

`captured` is a `CapturedPi` with nine buckets:

| Bucket | Filled by | Shape |
| --- | --- | --- |
| `tools` | `registerTool(tool)` | `Map<string, ToolDefinition>` |
| `commands` | `registerCommand(name, cmd)` | `Map<string, Omit<RegisteredCommand, "name" \| "sourceInfo">>` |
| `shortcuts` | `registerShortcut(keyId, opts)` | `Map<string, CapturedShortcut>` |
| `flags` | `registerFlag(name, value)` | `Map<string, unknown>` |
| `events` | `on(event, handler)` | `Map<string, Array<(...args) => unknown>>` |
| `eventsEmitted` | `events.emit(channel, data)` | `Map<string, unknown[]>` |
| `activeTools` | `registerTool`, `setActiveTools` | `string[]` (on registration, only `direct`/`model-only` tools with `defaultActive !== false` are added, mirroring the host) |
| `allTools` | read by `getAllTools()` | `ToolInfo[]` |
| `entries` | `appendEntry(customType, data)` | `Array<{ customType, data }>` |
| `usage` | `appendUsage(record)` | `UsageRecord[]` |

Spied `ExtensionAPI` members: `registerTool`, `registerCommand`, `registerShortcut`, `registerFlag`,
`getFlag`, `on`, `sendMessage`, `sendUserMessage`, `exec`, `getActiveTools`, `setActiveTools`,
`getAllTools`, `getThinkingLevel`, `appendEntry`, `appendUsage`, `events.emit`, `events.on`,
`getCommands`. Non-empty defaults:
`exec()` → `{ stdout: "", stderr: "", code: 0, killed: false }`, `getThinkingLevel()` → `"medium"`.
Anything you pass in `options` spreads over the defaults and wins.

`options.skills: readonly string[]` surfaces each name from `getCommands()` as a `RegisteredCommand`
shaped like a Pi skill — `name: "skill:<name>"`, `source: "skill"`,
`sourceInfo.path: "/mock/skills/<name>/SKILL.md"`, `sourceInfo.baseDir: "/mock/skills/<name>"`. An
explicit `getCommands` override in the same call replaces it entirely.

### `createMockUI`

Returns `vi.fn()` spies for the eleven `ExtensionUIContext` members tests actually exercise:
`notify`, `confirm`, `input`, `select`, `setWidget`, `setStatus`, `setWorkingMessage`,
`setHiddenThinkingLabel`, `onTerminalInput`, `pasteToEditor`, `setEditorComponent`.

### `MockCtxOptions`

| Option | Type | Default |
| --- | --- | --- |
| `hasUI` | `boolean` | `false` |
| `mode` | `string` | omitted (`"rpc"` for ACP hosts) |
| `cwd` | `string` | `"/tmp/test-cwd"` |
| `model` | `Model<Api>` | omitted |
| `branch` | `SessionEntry[]` | `[]` |
| `models` | `Model<Api>[]` | `[]` |
| `ui` | `Partial<ExtensionUIContext>` | `{}` |
| `sessionId` | `string` | `"test-session"` |
| `sessionName` | `string` | omitted (unnamed session) |

Other ctx stub defaults: `getSessionFile()` → `"/tmp/test-session.jsonl"`, `isIdle()` → `true`,
`isProjectTrusted()` → `true`, `signal` → `undefined`, `abort()`/`shutdown()`/`compact()` → no-op spies,
`hasPendingMessages()` → `false`, `getContextUsage()` → `undefined`, `getSystemPrompt()` → `""`,
`thinkingLevel` → `undefined`, `scopedModels` → `[]`, `getApiKeyAndHeaders()` → `{ ok: true, apiKey: "test-key", headers: {} }`,
`confirm()` → `true`, `input()` → `""`, `select()` → `undefined`. `exec` and `getThinkingLevel` live on the `pi` double
from `createMockPi`, not on the ctx.

## `session.ts` — synthetic transcripts

| Export | Signature |
| --- | --- |
| `makeUserMessage` | `(text: string) => UserMessage` |
| `makeAssistantMessage` | `(input: AssistantMessageInput) => AssistantMessage` |
| `makeToolResult` | `(input: ToolResultInput) => ToolResultMessage` |
| `makeMessageEntry` | `(message: Message) => SessionEntry` |
| `buildSessionEntries` | `(messages: Message[]) => SessionEntry[]` |
| `makeTodoToolResult` | `(details: unknown, text?: string) => ToolResultMessage` — `text` defaults to `"ok"` |

`AssistantMessageInput` is `{ text?, toolCalls? }`; `ToolResultInput` is
`{ toolCallId?, toolName, text?, details?, isError? }`, where `toolCallId` defaults to
`` `call-${toolName}-${Date.now()}` `` and `isError` defaults to `false`.

These builders cast through `as unknown as` because pi-ai and pi-coding-agent do not export their
internal discriminators. Keeping the casts here is the point — your test file stays clean.

## `theme.ts` — deterministic TUI fixtures

`makeTheme(overrides?: Partial<MockTheme>) => MockTheme` returns identity `fg`, `bg`, `bold`, and
`strikethrough`, so view tests assert plain text with no ANSI. `makeTui() => MockTui` returns a
`requestRender` spy.

## `stdout.ts` — stdout and TTY stub

| Export | Signature |
| --- | --- |
| `mockStdout` | `(isTTY: boolean \| (() => boolean)) => { stdoutWrite, restore }` |

`mockStdout` spies on `process.stdout.write` and pins `process.stdout.isTTY` for one test. The
boolean form installs a value descriptor; the function form installs a getter (for tests where
the TTY lookup itself throws). Call `restore()` to undo both mutations.

## `fetch.ts` — matcher-driven fetch stub

`stubFetch(matchers: FetchMatcher[]) => FetchStub`

Each `FetchMatcher` is `{ match(url, init), response(url, init) }`, tried in order. Every call is
recorded on `FetchStub.calls` as `{ url, init, signal }`. An unmatched URL throws
`` `stubFetch: no matcher for ${url}` ``. The stub installs via `vi.stubGlobal("fetch", …)`; the
repo's `unstubGlobals: true` restores it automatically between tests.
