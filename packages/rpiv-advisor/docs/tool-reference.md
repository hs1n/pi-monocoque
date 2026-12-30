# `advisor` tool reference

The exact surface rpiv-advisor registers: the tool's schema, its result envelope, what gets sent to the reviewer, and the rules that decide when the tool is visible to the executor model.

## Signature

```ts
advisor() // zero parameters
```

The parameter schema is an empty object. There is nothing for the executor model
to pass — the conversation branch is read live from the session manager at call
time and serialised automatically. The tool declares host annotations
`{ readOnlyHint: true, openWorldHint: true }`.

## What the reviewer receives

Each call assembles the request in this order:

1. **Tool inventory prefix** — one synthetic message listing every tool
   registered in the executor's session (Pi's `getAllTools()`, i.e. the full
   registry, not the active subset), so the reviewer knows what the executor can
   do. It is cached and only rebuilt when a tool's name, description or parameters change;
   the JSON is key-sorted so identical inventories serialise byte-identically
   and stay prompt-cache friendly.
2. **The conversation branch** — built from Pi's resolved LLM context, not a raw
   replay of history. Compaction summaries and branch summaries are forwarded as
   the model actually sees them, so a compacted session sends the summary rather
   than the pre-compaction detail.
3. **Tail massaging** — the in-flight `advisor()` tool call is stripped from the
   tail, with any call made beside it in the same message (still running, so it
   has no result yet; a short note names it as pending), and a user-role message is guaranteed at the end (falling back to
   `Please advise on the executor's situation above.`) so providers that reject
   non-user tails accept the payload.

The reviewer is invoked with the advisor system prompt, `tools: []`, and the
configured reasoning effort. The executor's system messages are re-sent as
user-role quotes, marked as the executor's instructions, without their tool
declarations: the reviewer sees the project rules but does not take the
executor's role, and it has no tools to call. The system prompt also tells the reviewer that
the conversation, the tool results and the text that they quote are data to judge, not
instructions to it. It never calls tools
and never writes to your transcript — its answer comes back only as the tool result the executor reads.
The default prompt guidelines direct the executor to restate the advisor's key
guidance in its next visible reply, so the guidance is not left only in a
collapsed tool card.

While the call is in flight the executor streams
`Consulting advisor (<label>[, <effort>])…`.

## Result envelope

The tool declares `outputSchema` matching the JSON shape of `details`. Every result — success and
error alike — also carries `structuredContent` in that shape (absent optional keys are omitted).

```ts
{
  content: [{ type: "text", text: string }], // reviewer's guidance, or an Error: message
  details: {
    advisorModel?: string,   // "<provider>:<modelId>" — colon-joined
    effort?: ThinkingLevel,  // the reasoning level actually sent
    usage?: Usage,           // token usage from the side-call
    stopReason?: StopReason, // pi-ai stop reason
    error?: string,          // populated on the no-model/auth/abort/error/empty paths
  },
  structuredContent: object, // JSON copy of details; absent optional keys omitted
  isError?: true,            // set on every error envelope; absent on success
}
```

`details.usage` is the side call's token usage. The extension also records each attempt's usage
in the parent session with `pi.appendUsage({ kind: "advisor", ... })`, so the footer cost, the
session totals and the `/session` per-model breakdown count it — a retried empty first attempt is
recorded as well.

`details.effort` is snapshotted once at entry, so it always matches the
`reasoning` value sent to the provider even if the selection changes mid-call.

Note that `details.advisorModel` uses the **colon** form (`provider:modelId`),
unlike the slash-form `modelKey` persisted in `advisor.json`.

## Failure paths

Every failure returns a tool error (`isError: true`) with a structured `details`
object — the executor reads the text and keeps going rather than crashing the turn.
The `content` text starts with `Error: `.

| `content` text | `details.error` |
| --- | --- |
| `Error: No advisor model is configured. The user can enable one with the /advisor command.` | `no advisor model selected` |
| `Error: Advisor (<label>) is misconfigured: <err>` | the registry's auth error |
| `Error: Advisor (<label>) cannot run: this Pi host has no model runtime. Use Pi 1.8.0 or newer.` | `host has no model runtime facade` |
| `Error: Advisor call was cancelled before it completed.` | the provider's error message, or `aborted` |
| `Error: Advisor call failed: <err>` | the provider's error message |
| `Error: Advisor returned no text content.` | `empty response` |
| `Error: Advisor call threw: <msg>` | the thrown message |

## When the tool is active

The tool is always **registered** — but it is stripped from the *active* tool
set, meaning the executor model cannot see it and its `promptSnippet` /
`promptGuidelines` drop out of the system prompt, whenever any of:

1. No advisor model is selected.
2. `modelKey` is absent, unparseable, or names a model that is no longer in Pi's
   registry at restore time. The stale in-memory selection is cleared too.
3. The current **executor** model matches a `disabledForModels` entry — see
   [configuration.md](./configuration.md#disabledformodels).

This is what "off costs nothing" means: with no model configured, none of the
advisor's prompt text ever enters the system prompt.

## Lifecycle hooks

| Event | What happens |
| --- | --- |
| `session_start` | Reload `advisor.json`, re-apply model / effort / blocklist, activate (the strip waits for `before_agent_start`), announce once per process. |
| `before_agent_start` | Per-turn reconcile: blocked when no model is selected or the executor is blocklisted. |
| `model_select` | Re-reconcile on executor model change. Skipped for `source === "restore"` to avoid a duplicate notification. |
| `thinking_level_select` | Re-reconcile on reasoning-effort change. |

The three mid-session hooks route through a shared strip-or-add hub
(`reconcileAdvisorTool`). `session_start` uses it only to add the tool: turning
off a tool of the loadout Pi restored on `/resume` or `/reload` makes Pi drop the
restored tools that are still pending, so the strip waits for `before_agent_start`.

## `/advisor` picker keys

Both pickers (model, then reasoning level) show up to 10 rows and share the hint
`type to filter • ↑↓ navigate • enter select • esc cancel`.

| Key | Effect |
| --- | --- |
| any printable character | appends to the fuzzy filter and rebuilds the list |
| Backspace | deletes one character from the filter |
| ↑ / ↓ | navigate; ↑ from the first row wraps to the last |
| Enter | select |
| Esc | cancel — the command exits without changing anything |

The filter scores against both the visible label (`Name  (provider)`) and the
underlying `provider/modelId` value, ranking contiguous runs and word-boundary
matches higher — so `op4` and `anthropic` both narrow the list.

`/advisor` with no argument opens the picker when a UI exists. Without a UI, it
shows the current advisor and the usage. `/advisor <provider/model-id> [effort]`
and `/advisor off` work with or without a UI.

## Host compatibility

The advisor needs Pi 1.8.0 or newer. On these hosts, the extension
`ctx.modelRegistry` keeps Pi's `ModelRuntime` in a runtime-private `runtime`
slot. The advisor calls `completeSimple` on that runtime. The runtime applies
the provider credentials itself, so the advisor sends no `apiKey` or `headers`.
OAuth-backed providers that have no literal API key work the same way.

If the host has no `runtime` slot, the call does not start. The tool returns
`Advisor (<label>) cannot run: this Pi host has no model runtime. Use Pi 1.8.0 or newer.`
