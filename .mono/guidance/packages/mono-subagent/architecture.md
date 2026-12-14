# mono-subagent

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the
`@hs1n/rpiv-*` family — never bump independently. Registers ONE tool, `Agent`, whose only
dispatch identities are two profiles: `scout` (read-only) and `worker` (writes). A call names a
profile (`subagent_type`) or a brief (`brief`), and a brief sets the profile. It replaced
the third-party `@tintinweb/pi-subagents` dispatcher; there are no named agents.

## Module map
```
index.ts      — registers `Agent` (parallel execution mode); resolveTarget (brief/subagent_type → profile), resolves model, wraps runProfile, sends progress, shapes the result; session_start conflict check
briefs.ts     — brief registry: BRIEF_DIRS_EVENT pull over pi.events, then `.mono/briefs`, parseBrief, briefPromptSection
details.ts    — PROFILE_NAMES, ProfileName, AgentPhase, AgentToolDetails: the result/progress contract (no runtime code besides the name list)
profiles.ts   — PROFILES: per-profile tool allowlist, extension allowlist, profile prompt
prompts/*.txt — the profile prompts (scout.txt, worker.txt), appended to the child's system prompt
render.ts     — renderAgentCall / renderAgentResult: TUI rows drawn from AgentToolDetails
runner.ts     — runProfile (one in-memory child AgentSession; onToolStart/onUsage/onSession progress), resolveModelKey, createLimiter (FIFO, abortable, queue position)
bash-guard.ts — checkReadOnlyCommand + readOnlyBashGuard: the inline extension that keeps scout bash read-only
worker-guard.ts — checkWorkerCommand / checkWorkerPath + workerGuard: the inline deny-list extension of every worker child
tool-summary.ts — summarizeToolCall: the ≤ 80-char `bash: git log -5` line of a child tool call (never file contents)
smoke/        — provider.ts (scripted faux model, `pi -e`) + run.mjs (`npm run smoke:subagent`: real `pi -p` per scenario, checks text and files). Not loaded by an install; excluded from coverage
config.ts     — reads `agents.<profile>` / `defaults` / `maxConcurrency` / `subagentTranscripts` / `workerGuard` / `confirmWorker` from mono-pi/models.json
pi-compat.ts  — childModelServices: hand the launcher's ModelRuntime (or legacy registry) to a child
```

## Rules
- **Two profiles, no more.** A specialised job is a **brief**: a markdown file with
  frontmatter `name` / `profile` / `description` and a playbook body. `Agent({ brief })` takes
  the profile from the brief. It appends `briefPromptSection(brief)` to the child's system
  prompt, after the profile prompt. A brief never adds tools and never changes the guard.
  Never add a named agent.
- **Three calls are error results that start no child.** A `subagent_type` that differs from
  the brief's profile. No `brief` and no `subagent_type`. An unknown brief: its message lists
  each brief with its description, and each broken file.
- **Brief discovery is a pull over `pi.events`, at dispatch time.** This package must not
  import a consumer (rpiv-pi). A consumer must not import this package. At each brief
  dispatch, `collectBriefDirs` emits `{ dirs: [] }` on `BRIEF_DIRS_EVENT`
  (`mono-subagent:brief-dirs`). Each provider pushes its directory inside its handler, before
  any `await`. The bus is a plain EventEmitter and does not replay events. Thus a push at load
  time is lost when the listener loads later. The pull at dispatch time makes load order
  unimportant.
- **Project briefs.** After the provider directories,
  `.mono/briefs/` under `ctx.cwd` load. A later file wins by name. The files are read again at
  each dispatch. Lookup is by map key from `readdir`. Never join the caller's string into a
  path.
- **`scout` is read-only by tool list AND by a bash guard.** It keeps `bash` for git history
  (`git log` / `show` / `diff`), and `readOnlyBash: true` loads `bash-guard.ts` as an inline
  extension that blocks each command not on its read-only allowlist (deny by default). Test
  runners and linters are blocked, because they run project code, so a scout cannot run tests.
  `filterExtensions` keeps the guard by its `<inline:…>` path; no profile regex matches it.
  `worker` is the only profile with `edit` / `write` and a full `bash`.
- **No recursion.** A child loads only the extensions its profile names (`scout`:
  rpiv-web-tools), matched on the resolved path, so this package never loads inside a child and
  `Agent` is never in a child's tool list.
- **Concurrency: two separate limiters.** Scouts share one limiter of `maxConcurrency`
  (default 6). Workers have their own limiter of 1 (`WORKER_CONCURRENCY`), so two workers never
  change the working tree at once. A worker never takes a scout slot.
- **Progress via `onUpdate`, each with a full `AgentToolDetails` copy.** `queued` +
  `queuePosition` when a call joins the queue. A new one each time its position changes (the
  limiter's `onQueued` listener). No `queued` update when a slot is free. `running` when the
  slot is granted, when the child session exists (with `transcriptPath`, before the file is
  written), on each child tool start (`toolCalls`, `recentTools` and `recentCalls`: last 5,
  oldest first) and after each assistant message (running `tokens` / `cost`, summed from
  `message_end` usage — `getSessionStats()` lags one message during the run). The final
  `details.phase` is `done` / `error` / `aborted`; a final `transcriptPath` exists only when
  the file does.
- **A call summary never holds file contents.** `edit` / `write` summaries are the path only;
  `bash` is the first line of the command. Keep it that way: the summaries go to the TUI.
- **`worker` is confirmed, then guarded.** `confirmWorker` (`ask` default / `allow` / `deny`)
  runs before the worker limiter, so the user answers at dispatch time. `ask` without an
  interactive TUI (`hasInteractiveUI`: print, json, RPC) is an error result, never a silent
  allow. An abort while the dialog is open is `aborted`. The dialog is `ui.select` (Pi's confirm is a
  select of `title\nmessage`) with a third answer, "Yes, for this session": `WorkerApproval`
  holds it per extension instance, `session_start` resets it, and the answer aborts the other
  open dialogs, which then start. Then `writeGuard: true` loads
  `worker-guard.ts` as an inline extension, unless `workerGuard: false`; `filterExtensions`
  keeps it by its `<inline:…>` path. The worker guard is a DENY list (the scout guard is an
  allow list): a command it cannot parse is blocked, and a nested script (`$(…)`, backticks,
  `( … )`, `sh -c`, `eval`, a heredoc fed to a shell) is checked by the same rules.
- **Conflict check at `session_start`.** Pi keeps the FIRST tool registered under a name, and
  `getAllTools()` throws during extension load. At session start, if the `Agent` tool Pi uses
  is not ours (`parameters !== AgentParams`), `ctx.ui.notify(CONFLICT_MESSAGE, "error")` names
  `pi remove npm:@tintinweb/pi-subagents`. The check never throws. It cannot see a foreign
  `Agent` that ours shadows.
- **A child shares the launcher's model services** (`childModelServices`), never a fresh
  runtime from disk — a fresh one drops `--api-key` keys and extension-registered providers.
  `docs/adr/0002` explains why this probe is not merged with rpiv-advisor's `advisor/sidecall.ts`.
- **Model: `agents.<profile>` → `defaults` → the parent's current model and thinking level.**
  An unknown model key is an error result, never a silent fallback. `models.json` is read fresh
  on each dispatch; orchestrator owns its schema and the `/mono-models` writes.
- **Teardown emits `session_shutdown` before `dispose()`** — `dispose()` alone never fires it.
- **Abort**: an already-aborted signal returns `stopReason: "aborted"` before the limiter, the
  resource load, `createAgentSession` and `prompt()` — `session.abort()` before `prompt()` does
  not stop the prompt. A call aborted while it waits for a slot leaves the limiter queue
  (`LimiterAbortError`) and never starts. During a run the signal aborts the child; `prompt()`
  resolves (not rejects) on abort, so the runner reports `stopReason: "aborted"`.
- **Limiter is FIFO**: `release()` hands the slot straight to the first waiter (`active` stays
  the same), and a raised `maxConcurrency` starts more waiters at once.
- **`stopReason: "length"` is an error result** that keeps the partial text — never a success.
- `PROFILE_NAMES` is mirrored as a literal in orchestrator's `SUBAGENT_PROFILE_NAMES`
  (`models-config-sources.ts`) — orchestrator never value-imports a sibling. Change both together.
  Likewise `CONFIRM_WORKER_MODES` ↔ `CONFIRM_WORKER_VALUES` (`models-config-subagent.ts`).
