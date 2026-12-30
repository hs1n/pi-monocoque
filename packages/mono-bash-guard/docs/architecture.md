# mono-bash-guard

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers no tool and no command. It registers these hooks:
`before_agent_start` adds the rules to the system prompt, `tool_call` blocks a `bash`, `edit`
or `write` call in the main session before it runs, `user_bash` resumes the agent after the user
runs a blocked command with `!`, and `session_start` / `session_shutdown` drop that state.

## Module map
```
index.ts   — before_agent_start pushes GUARD_GUIDELINE into
             event.systemPromptOptions.promptGuidelines (no duplicate, skipped when disabled);
             tool_call narrows bash/edit/write with isToolCallEventType, calls
             checkToolCall(toolName, input, ctx.cwd), reads the config fresh,
             returns { block: true, reason } for a rejection and remembers a
             blocked bash command; user_bash matches a `!` command against it
             (commandKey) and polls the session leaf until Pi records the output,
             then asks turnScheduler (@hs1n/mono-turn-kit) for a "bash-guard"
             turn (RESUME_MESSAGE_TYPE, key RESUME_REQUEST_KEY); a reset or a
             user prompt (before_agent_start, messageType not "custom")
             cancels it
config.ts  — loadBashGuardConfig: reads ~/.config/mono-bash-guard/config.json through
             loadJsonConfigWithLegacyFallback and parses it with parseBashGuardConfig
             from @hs1n/mono-guard-rules (mono-goal reads the same file with it);
             enabled, allowBranchPush and autoContinue fall back to true when not a
             boolean; protectedBranches falls back to DEFAULT_PROTECTED_BRANCHES
             unless every entry is a non-empty string. A file that exists but
             does not parse gives STRICT_BASH_GUARD_CONFIG: no push, the default
             protected branches. It warns once on stderr for each version of the
             file. malformedConfigPath names that file
README.md  — package front page
docs/configuration.md — the config file and its key
```

## Rules
- **The rules are shared, not copied.** `checkToolCall` comes from `@hs1n/mono-guard-rules`.
  `mono-subagent`'s worker guard uses the same function, so a rule change lands in both guards.
  Do not fork a rule here; change the library and its tests.
- **The project root comes from `ctx.cwd` on each call.** The library resolves it inside
  `checkToolCall`: the nearest folder at or above the session's cwd that has `.git`, else the
  cwd itself. A cwd with no `.git` that is HOME or a folder above it is no project. Then no path
  passes only because it is inside the root.
- **Block, do not ask.** The hook returns `{ block: true, reason }`. The reason names what was
  blocked and says to set `"enabled": false` in the config file. Non-TUI modes (`-p`, JSON, RPC)
  behave the same way.
- **Tell the model before the block.** `before_agent_start` appends one guideline with the rules,
  so the model plans commands inside the project and does not pay for a blocked call. The block
  reason stays the fallback.
- **The config is read per call and no state is module-level.** `loadBashGuardConfig()` reads the
  config fresh. The only state, the blocked commands and the resume timers, lives in the closure
  of the default export, so each registration (and each test) gets its own; there is no
  module-level singleton and no `globalThis` cache, so `test/setup.ts` needs no reset (the config
  file is in the `siblingConfigs` cleanup list there). `session_start` and `session_shutdown`
  clear the state.
- **`allowBranchPush` is this guard's choice, not the library's default.** The hook passes
  `{ allowBranchPush, protectedBranches }` to `checkToolCall`, and `guardGuideline(config)`
  builds the system-prompt line from the same values, so the model sees the configured list. The worker guard passes nothing, so a worker still
  cannot push. The push rule itself (protected branches, the option allowlist) lives in
  `mono-guard-rules`.
- **Resume waits for the record, not for the process.** Pi runs `user_bash` handlers before the
  command and records the output after they return, so the handler cannot see the result. It
  polls `sessionManager.getLeafId()` every `RESUME_POLL_MS` until the leaf moves, then resumes
  only if the new leaf is that command's `bashExecution` message and the agent is idle. Any other
  new leaf, a session restart, or `RESUME_MAX_WAIT_MS` ends the wait. The resume is a request to
  the turn scheduler (ADR-0025), not a direct `sendMessage`: the scheduler sends it when the
  session is idle and no message is pending, and it does not count toward the session budget. A
  user prompt that starts a run first cancels it. The handler never replaces
  the execution (no `operations` / `result`), so the user's shell settings stay in effect. Timers
  are `unref`'d.
- **No tool registration.** The package imports only `@earendil-works/pi-coding-agent` (type
  only), `@hs1n/mono-guard-rules`, `@hs1n/mono-turn-kit` and `@hs1n/rpiv-config`; do not add `typebox`,
  `pi-ai` or `pi-tui` as peers unless the sources import them (`check:unused-deps` polices the
  manifest).
- **Known limit: `powershell` is not checked.** The guard hooks the `bash` tool only. On a host
  where the model runs commands through `powershell`, that tool is not covered.
- **Known limit: a child session does not load this package.** `mono-subagent` keeps only the
  extensions a profile names, so the guard acts on the main agent. A `worker` child has its own
  copy of the same rules through `worker-guard.ts`; `scout` and `reviewer` keep the read-only
  allowlist (`bash-guard.ts`).
