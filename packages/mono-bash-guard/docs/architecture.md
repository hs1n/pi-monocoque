# mono-bash-guard

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers no tool and no command. It registers two hooks:
`before_agent_start` adds the rules to the system prompt, and `tool_call` blocks a `bash`, `edit`
or `write` call in the main session before it runs.

## Module map
```
index.ts   — before_agent_start pushes GUARD_GUIDELINE into
             event.systemPromptOptions.promptGuidelines (no duplicate, skipped when disabled);
             tool_call narrows with isToolCallEventType("bash" | "edit" | "write"), resolves
             the project root from ctx.cwd, reads the config fresh, returns
             { block: true, reason } for a rejection
config.ts  — loadBashGuardConfig: reads ~/.config/mono-bash-guard/config.json through
             loadJsonConfigWithLegacyFallback; a non-boolean enabled falls back to true
README.md  — package front page
docs/configuration.md — the config file and its key
```

## Rules
- **The rules are shared, not copied.** `checkCommand`, `checkPath`, `findProjectRoot` and
  `resolveReal` come from `@hs1n/mono-guard-rules`. `mono-subagent`'s worker guard uses the same
  functions, so a rule change lands in both guards. Do not fork a rule here; change the library
  and its tests.
- **The project root comes from `ctx.cwd` on each call.** `resolveReal(ctx.cwd, ".")` then
  `findProjectRoot`: the nearest folder at or above the session's cwd that has `.git`, else the
  cwd itself.
- **Block, do not ask.** The hook returns `{ block: true, reason }`. The reason names what was
  blocked and says to set `"enabled": false` in the config file. Non-TUI modes (`-p`, JSON, RPC)
  behave the same way.
- **Tell the model before the block.** `before_agent_start` appends one guideline with the rules,
  so the model plans commands inside the project and does not pay for a blocked call. The block
  reason stays the fallback.
- **The switch is read per call and state stays zero.** `loadBashGuardConfig()` reads the config
  fresh; the package has no module-level singleton and no `globalThis` cache, so it needs no reset
  in `test/setup.ts` (the config file is in the `siblingConfigs` cleanup list there).
- **No tool registration.** The package imports only `@earendil-works/pi-coding-agent` (type +
  `isToolCallEventType`), `@hs1n/mono-guard-rules` and `@hs1n/rpiv-config`; do not add `typebox`,
  `pi-ai` or `pi-tui` as peers unless the sources import them (`check:unused-deps` polices the
  manifest).
- **Known limit: `powershell` is not checked.** The guard hooks the `bash` tool only. On a host
  where the model runs commands through `powershell`, that tool is not covered.
- **Known limit: a child session does not load this package.** `mono-subagent` keeps only the
  extensions a profile names, so the guard acts on the main agent. A `worker` child has its own
  copy of the same rules through `worker-guard.ts`; `scout` and `reviewer` keep the read-only
  allowlist (`bash-guard.ts`).
