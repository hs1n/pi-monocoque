# API reference

Every export of `@hs1n/rpiv-test-utils`, grouped by module. `index.ts` re-exports all nine
modules, so everything below is reachable from a single bare-name import:

```ts
import { createMockPi, makeTheme, stubFetch } from "@hs1n/rpiv-test-utils";
```

`verifyShipManifest` has its own page: [ship-manifest.md](./ship-manifest.md).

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

`captured` is a `CapturedPi` with eight buckets:

| Bucket | Filled by | Shape |
| --- | --- | --- |
| `tools` | `registerTool(tool)` | `Map<string, ToolDefinition>` |
| `commands` | `registerCommand(name, cmd)` | `Map<string, Omit<RegisteredCommand, "name" \| "sourceInfo">>` |
| `shortcuts` | `registerShortcut(keyId, opts)` | `Map<string, CapturedShortcut>` |
| `flags` | `registerFlag(name, value)` | `Map<string, unknown>` |
| `events` | `on(event, handler)` | `Map<string, Array<(...args) => unknown>>` |
| `eventsEmitted` | `events.emit(channel, data)` | `Map<string, unknown[]>` |
| `activeTools` | `registerTool`, `setActiveTools` | `string[]` |
| `allTools` | read by `getAllTools()` | `ToolInfo[]` |

Spied `ExtensionAPI` members: `registerTool`, `registerCommand`, `registerShortcut`, `registerFlag`,
`getFlag`, `on`, `sendMessage`, `sendUserMessage`, `exec`, `getActiveTools`, `setActiveTools`,
`getAllTools`, `getThinkingLevel`, `events.emit`, `events.on`, `getCommands`. Non-empty defaults:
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
`getApiKeyAndHeaders()` → `{ ok: true, apiKey: "test-key", headers: {} }`, `confirm()` → `true`,
`input()` → `""`, `select()` → `undefined`. `exec` and `getThinkingLevel` live on the `pi` double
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

## `fetch.ts` — matcher-driven fetch stub

`stubFetch(matchers: FetchMatcher[]) => FetchStub`

Each `FetchMatcher` is `{ match(url, init), response(url, init) }`, tried in order. Every call is
recorded on `FetchStub.calls` as `{ url, init, signal }`. An unmatched URL throws
`` `stubFetch: no matcher for ${url}` ``. The stub installs via `vi.stubGlobal("fetch", …)`; the
repo's `unstubGlobals: true` restores it automatically between tests.

## `exec.ts` — git exec stub

`stubGitExec(spec?: GitExecSpec) => vi.fn`

`GitExecSpec` is `{ branch?, commit?, user?, userError? }`. The returned spy answers three git
invocations and returns an empty success for everything else (including non-`git` commands):

| Args | Result |
| --- | --- |
| `rev-parse --abbrev-ref HEAD` | `stdout: "<branch>\n"` |
| `rev-parse --short HEAD` | `stdout: "<commit>\n"` |
| `config user.name` | `stdout: "<user>\n"`, or throws `userError` when set |

Results use the real `ExecResult` shape: `{ stdout, stderr, code, killed }`.

## `spawn.ts` — child-process stub

`makeSpawnStub(script?: SpawnScript) => SpawnStub`

An `EventEmitter` with `stdout`/`stderr` emitters, a `killed` flag, `kill()`, and
`settleAfterKill(code)` (emits `close`). On the next tick it emits any scripted `stdout`/`stderr`
data, then either `error` (when `script.error` is set) or `close` with `script.exitCode ?? 0`. Set
`neverSettles: true` to model a hung process and drive it manually.

## `fs.ts` — guidance-tree writer

`writeGuidanceTree(projectDir: string, spec: Record<string, string>) => void`

Writes each `relPath → content` pair under `projectDir`, creating parent directories as needed.
Paths in `spec` use `/` and are re-joined with the platform separator, so the same spec works on
every OS.
