# mono-edit-guard

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the
`@hs1n/*` family — never bump independently. It is a fork package (like `mono-subagent`),
so it uses the `mono-*` name and scope. It registers no tool and no command. It registers two
hooks: `before_agent_start` adds the limits to the system prompt, and `tool_call` blocks an
`edit` or `write` call before it runs.

## Module map
```
index.ts   — before_agent_start pushes guardGuideline(limits) into
             event.systemPromptOptions.promptGuidelines (no duplicate); tool_call narrows with
             isToolCallEventType("edit" | "write"), reads the limits fresh, returns
             { block: true, reason } for a rejection
guard.ts   — local re-export surface for the pure checks in @hs1n/mono-guard-rules
             (editNewTexts / writeContent, countLines, longestRepeatedRun,
             checkEditInput / checkWriteInput, guardGuideline, DEFAULT_LIMITS,
             GuardVerdict); the shared library is the one implementation
config.ts  — loadEditGuardLimits: reads ~/.config/mono-edit-guard/config.json through
             loadJsonConfigWithLegacyFallback; a bad key falls back to its default alone
README.md  — package front page
```

## Rules
- **Two checks, in this order.** First the line limit (edit: one `newText` over `maxEditLines`,
  default 150; write: `content` over `maxWriteLines`, default 400). Then a run of identical
  non-blank lines that reaches `maxRepeatedLines` (default 8). A blank line breaks a run.
  Lines compare with their indentation; trailing whitespace and a CR are ignored. A final
  newline does not count as another line.
  The first failing check decides the reason.
- **Tell the model before the block.** `before_agent_start` appends one guideline with the
  current limits to the system prompt, so the model plans small calls and does not pay for a
  large generation only to be blocked. The block reason stays the fallback: it names the
  measured size or the repeated line, the limit, and the retry (split into smaller edit calls;
  for a large write, write a skeleton first and fill it with smaller edits).
- **The guard cannot stop a truncated JSON argument.** When the model's output is cut inside
  the JSON of a tool call, Pi rejects the call before `tool_call` fires. The guard covers the
  calls that parse but carry too much text or visibly corrupted text. The remedy for truncated
  output is a different model or a new session.
- **Every edit input shape is checked.** Pi normalizes a single edit object and a legacy
  `{ oldText, newText }` input before execution, but the hook also handles a JSON-encoded
  `edits` string and the legacy top-level `newText`, so no shape skips the guard.
- **Limits are read per call and state stays zero.** `loadEditGuardLimits()` reads the config
  fresh; the package has no module-level singleton and no `globalThis` cache, so it needs no
  reset in `test/setup.ts` (the config file is in the `siblingConfigs` cleanup list there).
- **No tool registration.** The package imports only `@earendil-works/pi-coding-agent` (type +
  `isToolCallEventType`), `@hs1n/mono-guard-rules` and `@hs1n/rpiv-config`; do not add `typebox`,
  `pi-ai` or `pi-tui` as peers unless the sources import them (`check:unused-deps` polices the
  manifest).
- **A worker child runs the same checks.** `mono-subagent`'s worker guard imports the same shared
  checks from `@hs1n/mono-guard-rules` and reads the same `mono-edit-guard/config.json` limits, so
  the line and repeat limits apply in a `worker` child as well as the main agent. Change the shared
  behaviour in the library, not in one guard.
