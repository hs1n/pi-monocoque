# mono-subagent

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the
`@hs1n/*` family — never bump independently. Registers ONE tool, `Agent`, whose only
dispatch identities are three profiles: `scout` and `reviewer` (read-only) and `worker`
(writes). Each call names a profile (`subagent_type`, required). It replaced the third-party
`@tintinweb/pi-subagents` dispatcher; there are no named agents.

## Module map
```
README.md     — package front page (install, quick start, configuration, reference)
index.ts      — registers `Agent` (parallel execution mode); resolves model, wraps runProfile, sends progress, shapes the result; `recordSubagentUsage` (the child's usage entry in the parent session); session_start conflict check and transcript prune; agent_end overview clear; session_shutdown dispose
approvals.ts  — the per-profile confirmation gate: per-profile session approval and open dialog controllers, the confirm decision (mode, interactive UI, abort), the `mono-subagent-approval` session entry it appends itself, and branch replay on session_start, session_compact and session_tree (via `createApprovals()` → `attach(pi)` / `confirm(...)`)
dispatch-state.ts — the one fold of AgentToolDetails updates: mergeDetails, foldDispatch, createDispatchStore, isFinalPhase and the recentCalls fallback
overview.ts   — pure overview state: OverviewEntry, reduceOverview (batch policy over foldDispatch), formatOverview (themes the lines)
overview-widget.ts — createOverviewController: the TUI widget (ticker, 5 s clear, plain string[] lines, no-op without a TUI), hasInteractiveUI
subagents-overlay.ts — the `/subagents` command: transcript tail reader, overlay component, openSubagentsOverlay (the dispatch store is in dispatch-state.ts)
details.ts    — PROFILE_NAMES, ProfileName, AgentPhase, AgentToolDetails: the result/progress contract (no runtime code besides the name list)
output-schema.ts — AgentOutputSchema: the TypeBox outputSchema mirroring the final AgentToolDetails JSON shape
profiles.ts   — PROFILES: per-profile tool allowlist, extension allowlist, profile prompt, and the one guard declaration (name, inline path, switch, factory)
output-limit.ts — limitAgentOutput: truncate the final child text and spill the full text to a temp file (`details.fullOutputPath`)
prompts/*.txt — the profile prompts (scout.txt, reviewer.txt, worker.txt), appended to the child's system prompt
render.ts     — renderAgentCall / renderAgentResult: TUI rows drawn from AgentToolDetails
transcripts.ts — transcript folder layout and the 14-day prune of old child files
runner.ts     — runProfile (one child AgentSession, in memory or a session file; onToolStart/onUsage/onSession progress), filterExtensions (no-recursion allowlist + guard), addMessageUsage, resolveModelKey, createLimiter (FIFO, abortable, queue position)
secret-paths.ts — SECRET_PATH_RULES, checkSecretPath, checkSecretWord, checkSecretToolInput: the secret-path deny list of the read-only profiles (`~`, `@`, `file://`, globs, braces and symlinks resolved)
bash-guard.ts — checkReadOnlyCommand + checkSecretCommand + readOnlyBashGuard: the inline extension that keeps read-only profile bash read-only and denies reads of secret paths through `bash`, `read`, `grep`, `find` and `ls`; shares `matchesOption` and `FIND_BLOCKED_OPTIONS` with @hs1n/mono-guard-rules, while its tokenizer stays separate (ADR-0014: the allowlist rejects expansions and redirects outright, while the deny-list parser decodes quotes/escapes/ANSI-C strings and records redirects/heredocs/process substitutions/nested scripts as data)
worker-guard.ts — workerGuard: the inline deny-list extension of every worker child; checkToolCall and the rules come from @hs1n/mono-guard-rules, shared with mono-bash-guard, and it runs the shared edit-size/repeated-line checks from edit-guard-limits.ts (same config as mono-edit-guard)
edit-guard-limits.ts — loadEditGuardLimits: reads the mono-edit-guard config limits fresh for a worker child
tool-summary.ts — summarizeToolCall: the ≤ 80-char `bash: git log -5` line of a child tool call (never file contents)
smoke/        — provider.ts (scripted faux model, `pi -e`) + run.mjs (`npm run smoke:subagent`: real `pi -p` per scenario, checks text and files). Not loaded by an install; excluded from coverage
config.ts     — reads `agents.<profile>` / `defaults` / `maxConcurrency` / `subagentTranscripts` / `workerGuard` / `confirm` (plus legacy `confirmWorker`) / `guidance` from mono-pi/models.json
pi-compat.ts  — childModelServices: hand the launcher's ModelRuntime to a child; warn once per process when the host has none
```

## Rules
- **Text from a child or a parent model reaches the terminal cleaned.** `terminalText`
  (`tool-summary.ts`) removes whole escape sequences, C0/C1 controls and bidi overrides and keeps
  line breaks; `oneLine` builds on it. The result preview and the confirm dialog's task use it, so
  a child's text or a prompt cannot write the clipboard (OSC 52) or hide part of a task (SGR 8).
  When the task is longer than the dialog shows, the dialog says how many characters are not shown.
- **Three profiles, no more.** A specialised job is a profile plus a task prompt. Never add a
  named agent.
- **Annotations stay minimal.** The `Agent` tool declares only `openWorldHint: true`; `readOnlyHint`
  and `destructiveHint` depend on `subagent_type` (scout/reviewer read-only, worker writes), so a
  static hint would mislead permission consumers. Keep the profile rules in the per-profile docs. `scout` investigates, verifies and checks claims; `reviewer` reviews a diff,
  plan, design or claim and returns findings with severity and evidence; `worker` writes.
- **`subagent_type` is required by the schema.** Pi validates the arguments before `execute`,
  so a call without a known profile is an error result and starts no child. `execute` does not
  check it again.
- **`scout` and `reviewer` are read-only by tool list AND by a bash guard.** Both keep `bash`
  for git history (`git log` / `show` / `diff`), and their guard declaration loads `bash-guard.ts`
  as an inline extension that blocks each command not on its read-only allowlist (deny by
  default). Test runners and linters are blocked, because they run project code, so neither
  profile can run tests. `reviewer` has the same tools, extensions and guard as `scout`; its
  prompt is the difference: it returns severity-rated findings with evidence. `worker` is the
  only profile with `edit` / `write` and a full `bash`.
- **The read-only guard also denies well-known secret paths** (`SECRET_PATH_RULES` in
  `secret-paths.ts`): each path argument of an allowed `bash` command, and the path inputs of
  `read`, `grep`, `find` and `ls`, because a fetched page can steer a child to read a key and send
  it out through `web_fetch`. It is a deny list, not a boundary: a recursive `grep` over a parent
  folder still reads the files below it. Keep the list in that one constant. Details:
  [worker-safety.md](worker-safety.md#secret-paths).
- **No recursion.** The host loads the installed extension factories during the child's resource
  load; `filterExtensions` then keeps only the profile's named extensions (`scout` and
  `reviewer`: rpiv-web-tools), matched on the resolved path, plus the guard, and drops the
  rest. Other
  factories can run during the load, but their tools and handlers never reach the child, and this
  package is dropped, so `Agent` is never in a child's tool list. A guard that fails to load is an
  error result (fail closed), never a guardless child.
- **Concurrency: two separate limiters.** `scout` and `reviewer` share one read-only limiter of
  `maxConcurrency` (default 6). `worker` has its own limiter of 1 (`WORKER_CONCURRENCY`), so two
  workers never change the working tree at once. A worker never takes a read-only slot.
- **Progress via `onUpdate`, each with a full `AgentToolDetails` copy.** `queued` +
  `queuePosition` when a call joins the queue. A new one each time its position changes (the
  limiter's `onQueued` listener). No `queued` update when a slot is free. `running` when the
  slot is granted, when the child session exists (with `transcriptPath`, before the file is
  written), on each child tool start (`toolCalls`, `recentTools` and `recentCalls`: last 5,
  oldest first) and after each message with usage (running `tokens` / `cost`, summed from
  `message_end` usage of assistant and toolResult messages — `getSessionStats()` lags one message
  during the run). The final
  `details.phase` is `done` / `error` / `aborted`; a final `transcriptPath` exists only when
  the file does.
- **A call summary never holds file contents.** `edit` / `write` summaries are the path only;
  `bash` is the first line of the command. Keep it that way: the summaries go to the TUI.
- **The final child text stays inside the inline budget.** `limitAgentOutput` runs the host
  `truncateHead` against `DEFAULT_MAX_LINES` / `DEFAULT_MAX_BYTES`; on overflow it spills the full
  text to `$TMPDIR/mono-subagent-XXXXXX/result.txt`, records `details.truncation` and
  `details.fullOutputPath`, and appends the truncation footer. Short results are returned untouched.
  At `session_start`, spill directories older than 24 hours under `$TMPDIR` are pruned — the same
  24-hour retention policy as `rpiv-web-tools`' `web_fetch` spill ([docs](../../rpiv-web-tools/docs/tools.md)).
- **A child's text reaches the parent as data.** A done result is one status line (profile,
  `done`, tool calls, tokens, cost), then `SUBAGENT_DATA_NOTE` and the child's text inside
  `<subagent_result>` tags (`wrapSubagentText`, the same form as `wrapUntrusted` in
  rpiv-web-tools); a copy of the closing tag inside is escaped. A `length` result keeps its
  "output token limit" sentence and the usage outside the tag and wraps only the partial answer. The truncation
  footer goes after the closing tag, with a line that says the spill file is untrusted too. Pi's
  own messages (aborted, failed, denied, no text) are not wrapped. The `details` shape does not
  change. The expanded TUI preview shows the note and the tags.
- **Derived `details` for truncation live on the final result only.** Progress updates never carry
  `truncation` or `fullOutputPath`; they keep the same shape across a run.
- **Final results carry `structuredContent`.** `finish` returns a JSON copy of the final
  `AgentToolDetails` matching `AgentOutputSchema`, on success and error/aborted results; progress
  updates omit it. A change to `AgentToolDetails` updates `output-schema.ts` in the same edit.
- **The `Agent` prompt text is config-driven.** `models.json` `guidance` overrides `description`,
  `promptSnippet` and `promptGuidelines` (validated via `@hs1n/rpiv-config`); defaults name `Agent`
  and cover profile choice, parallel dispatch and self-contained prompts. Read once at registration;
  restart Pi after editing.
- **Every profile is confirmed, then guarded.** `confirm.<profile>` (`allow` default / `ask` /
  `deny`; legacy `confirmWorker` for `worker`) runs before the profile's limiter, so the user answers
  at dispatch time. The first present value in the precedence decides. An unknown value, such as
  `"Ask"`, gives `ask` for that profile. It warns once for each profile and value. It does not fall
  through to a later key or to `allow`. `ask` without an interactive TUI (`hasInteractiveUI`:
  print, json, RPC) is an error result, never a silent allow. An abort while the dialog is open is `aborted`. The dialog is
  `ui.select` (Pi's confirm is a select of `title\nmessage`) with a third answer, "Yes, for this
  session": `approvals.ts` holds it per profile (`createApprovals()` returns `{ attach, confirm }`;
  `attach(pi)` registers the replay hooks for `session_start`, `session_compact` and
  `session_tree`). `confirm` itself appends the answer as a `custom` session entry
  (`APPROVAL_ENTRY_TYPE`, `mono-subagent-approval`, `{ profile }`) — no caller can forget to
  persist it — and the replay rebuilds the flags from the branch on those three events — so a
  `/reload` keeps it and a branch without the entry asks again. The answer aborts the other open
  dialogs of that profile, which then start. A session answer for one profile never silences
  another. Then the worker
  guard declaration loads
  `worker-guard.ts` as an inline extension, unless `workerGuard: false`; `filterExtensions`
  keeps it by the declaration's `<inline:…>` path. The worker guard is a DENY list (the read-only guard is an
  allow list): a command it cannot parse is blocked, a nested script (`$(…)`, backticks,
  `( … )`, `sh -c`, `eval`, a heredoc fed to a shell) is checked by the same rules, and the
  commands of `xargs` and `find -exec` are checked as well (an `xargs` target the rules block is
  blocked, and `rm`/`git`/shell/privilege targets are denied because `xargs` appends arguments the
  guard cannot see). It blocks any `rm` outside the project root (and `.git/`), destructive or
  out-of-root `find`, brace expansion and `$` expansion it cannot read, unknown wrapper options,
  `busybox` options, risky environment assignments (`HOME`, `GIT_DIR`, `BASH_FUNC_*` included),
  unknown git global options, risky git config writes (a `--rename-section` and long-option
  abbreviations of `--global`/`--file` as well) and a `git config` write with
  `-C`/`--git-dir`/`--work-tree`, and a `git checkout` or `restore` with a glob pathspec (quoted
  or not). A pipe into a compound command is blocked, and a `cd` in a pipe member or background
  job loses the tracked folder instead of moving it; a background `eval` gets its own state copy.
  A shell path that normalizes to stdin (`/dev/fd/0`, `/tmp/../dev/stdin`) is read as stdin. The
  path resolver follows symlinks component by component, so `link/../x` cannot collapse lexically
  out of the root.
- **`/subagents` opens a floating overlay of the session's dispatches.** `createDispatchStore`
  (in `dispatch-state.ts`, shared with the overview) folds every update and final result into a
  per-session record (the latest `AgentToolDetails` fields, merged and snapshotted, with
  `startedAt` / `endedAt`), bounded at 50 dispatches by
  dropping the oldest final one, and cleared at `session_start`. It outlives the overview widget's
  clear, so a dispatch stays inspectable after the turn ends. The command uses the shared
  `hasInteractiveUI` check; print, json and RPC modes get an error notification, and an older host
  with no `mode` field falls back to `hasUI`. The overlay is a `ctx.ui.custom`
  component with `{ overlay: true }` (centered, 80% width and max height), closed with the select
  cancel key or `done()` (never `handle.hide()`). Select up/down with the injected `tui.select.*`
  keybindings. It shows the phase counts and batch totals, the list of dispatches, the selected
  dispatch's status (phase, queue position, model, stop reason, tool calls, tokens, cost, elapsed,
  error, last 2 call summaries) and the tail of the selected child's transcript. A 1 s timer calls
  `tui.requestRender()` and is cleared by `dispose()` and by close. Renderers read the live store
  and transcript on each `render` (no cache). `readTranscriptTail` reads at most the last 64 KiB of
  the child's JSONL session file (a direct read of Pi's session-file format, not a public host read
  API — update the parser if that format changes), drops a partial first or last line, parses only readable text
  (assistant text, tool calls via `summarizeToolCall`, tool results, user text), skips thinking and
  system entries, and returns the last lines. The overlay asks for as many lines as the free
  rows of its height budget hold; `TRANSCRIPT_TAIL_LINES` (12) is the default of the reader only. The transcript tail is the only place child file
  text reaches the TUI, and only while the user has the overlay open; the agent tool row and the
  overview widget still never show file contents. Every overlay path is best effort and never
  throws.
- **`/subagents` is the only way into the overlay.** The overview widget and the `Agent` rows are
  plain text with no mouse handler; there is no `selectedId` plumbing. The overview widget gets a
  `string[]` from `formatOverview`, so Pi's array-form widget rules apply (including its 10-line
  cap). The overlay opens on the first non-final dispatch, or the last entry when all are final;
  up/down moves the selection and the select cancel key closes it. The `Agent` renderers read
  persisted results through `normalizeDetails` (`dispatch-state.ts`) and render plain rows.
- **Conflict check at `session_start`.** Pi keeps the FIRST tool registered under a name, and
  `getAllTools()` throws during extension load. At session start, if the `Agent` tool Pi uses
  is not ours (`parameters !== AgentParams`), `ctx.ui.notify(CONFLICT_MESSAGE, "error")` names
  `pi remove npm:@tintinweb/pi-subagents`. The check never throws. It cannot see a foreign
  `Agent` that ours shadows.
- **A child shares the launcher's model runtime when the facade exposes it** (`childModelServices`);
  if the `runtime` slot is missing it returns no option, and the host builds its own runtime for
  the child. That case warns once per process with `console.warn` (`MISSING_RUNTIME_WARNING`), the
  same path as the config warnings, and names what the child loses.
- **Model: `agents.<profile>` → `defaults` → the parent's current model and thinking level.**
  An unknown model key is an error result, never a silent fallback. `models.json` is read fresh
  on each dispatch. This package owns the schema, and the user edits the file by hand.
- **Teardown emits `session_shutdown` before `dispose()`** — `dispose()` alone never fires it.
- **A child's usage is recorded in the parent session.** After `runProfile` returns, `recordSubagentUsage` calls `recordSideCallUsage(pi, { kind: "subagent", provider, model, usage, note: "<profile>: <description>" })` from `@hs1n/mono-sidecall` when any message carried usage. `runner.ts` sums the full `Usage` shape (`addMessageUsage`), adds, after the run, the usage of the child's `usage`, `compaction` and `branch_summary` entries (`addEntryUsage`, the entries `getSessionStats()` also counts, so a child that auto-compacted is not undercounted), keeps the provider and model of the first usage-bearing message (`messageUsageSource`), and falls back to the resolved child model; that fallback chain stays in `recordSubagentUsage`. Best effort: a host without `appendUsage`, or a throwing one, never fails a dispatch. The footer cost, the session totals and the `/session` per-model breakdown count the entry; progress updates and `details.tokens` / `details.cost` are unchanged.
- **The child's prompt is sent as text** (`session.prompt(prompt, { expandPromptTemplates: false })`),
  so a prompt that starts with `/` is never taken as an extension command.
- **Abort**: an already-aborted signal returns `stopReason: "aborted"` before the limiter, the
  resource load, `createAgentSession` and `prompt()` — `session.abort()` before `prompt()` does
  not stop the prompt. A call aborted while it waits for a slot leaves the limiter queue
  (`LimiterAbortError`) and never starts. During a run the signal aborts the child; `prompt()`
  resolves (not rejects) on abort, so the runner reports `stopReason: "aborted"`.
- **Limiter is FIFO**: `release()` hands the slot straight to the first waiter (`active` stays
  the same), and a raised `maxConcurrency` starts more waiters at once.
- **`stopReason: "length"` is an error result** that keeps the partial text — never a success.
