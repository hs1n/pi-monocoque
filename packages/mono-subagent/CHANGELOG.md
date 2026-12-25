# Changelog

All notable changes to `@hs1n/mono-subagent` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Removed
- **The mouse-click entry points to the `/subagents` overlay.** The overview widget and the `Agent` tool rows no longer handle clicks, and the overlay ignores a preselected dispatch. Deleted `clickable.ts`; `/subagents` is the only way to open the overlay. `formatOverview` now returns plain `string[]` lines.

### Added
- **"Yes, for this session" survives `/reload`, `/compact`, a `/tree` jump and a `/resume` of that session.** The answer is saved as a `custom` session entry (`mono-subagent-approval`, `{ profile }`) and the per-profile approval flags are rebuilt from the branch at `session_start`, `session_compact` and `session_tree`. A new session, or a branch with no such entry, asks again.
- **A child's usage is recorded in the parent session.** After each dispatch `pi.appendUsage` gets `{ kind: "subagent", provider, model, usage, note: "<profile>: <description>" }`, so the footer cost, the session totals and the `/session` per-model breakdown count the child. Best effort: a missing or throwing `appendUsage` never fails a dispatch.

### Changed
- **Side-call plumbing now comes from `@hs1n/mono-sidecall`.** The best-effort usage recorder and profile prompt loader are shared with `rpiv-advisor` and `mono-goal`. Behaviour is unchanged, including the provider/model fallback chain; the `streamSimple` probe in `pi-compat.ts` stays separate (ADR-0002).
- **Subagent approvals live in one module.** `approvals.ts` owns the per-profile session approval, the open dialog controllers, the confirm decision (mode, interactive UI check, abort), the `mono-subagent-approval` session entry and the branch replay hooks for `session_start`, `session_compact` and `session_tree`. `createApprovals()` returns `{ attach(pi), confirm(...) }`; `confirm` appends the session entry itself, so no caller passes a persistence callback or an approval object. Behaviour is unchanged.
- **BREAKING: every profile starts without a question, and the new `confirm` key sets it per profile.** The default moved from `"ask"` to `"allow"`: a `worker` no longer asks before it starts, so the worker guard (deny list) is the only net unless you opt in. `confirm` takes a mode (`"ask"` | `"allow"` | `"deny"`) for all profiles or an object with one per profile (`{ scout?, reviewer?, worker? }`); an unknown key or value falls back to `"allow"`. The dialog, its "Yes, for this session" answer and the session notice are per profile: a session answer for a worker does not silence an asking scout. `confirmWorker` is kept as the legacy key for `worker` only, so an existing `"confirmWorker": "deny"` or `"ask"` keeps working. Migration: add `"confirm": { "worker": "ask" }` to `~/.config/mono-pi/models.json` to restore the old behavior.
- **The `Agent` tool declares `annotations: { openWorldHint: true }`.** `readOnlyHint` and `destructiveHint` are profile-dependent, so they stay unset. It also declares `outputSchema` and returns matching `structuredContent` on final results (success, error and aborted).
- **A `worker` child now enforces the edit guard's line and repeated-line limits.** The worker guard imports the shared checks from `@hs1n/mono-guard-rules`, reads the same `mono-edit-guard/config.json` limits, and adds the current-limit guideline to the child system prompt.
- **`Agent` output is truncated to the host inline budget.** On overflow the full child text spills to a temp file recorded in `details.fullOutputPath`, with `details.truncation` and a footer in the content. Spill directories older than 24 hours under `$TMPDIR` are pruned at session start.
- **The `Agent` tool sets `promptGuidelines` and reads `guidance` overrides from `models.json`.** Defaults name `Agent`; `description`, `promptSnippet` and `promptGuidelines` can be overridden.
- **The `/subagents` overlay uses the same interactive-UI check as the widget and confirm dialog** (older hosts with no `mode` field now open the overlay instead of getting an error).
- **The worker guard narrows guarded tool calls with `isToolCallEventType`.** Behaviour is unchanged.
- **Each child guard is declared once.** `ProfileSpec.guard` carries the guard's name, inline path, enable rule and factory; `runner.ts` derives the factory list, extension filter and fail-closed check from that declaration instead of separate `readOnlyBash` / `writeGuard` flags. Behaviour is unchanged.
- **Dispatch details are folded in one module.** `dispatch-state.ts` owns partial-update merging, phase finality, array snapshots and the `recentCalls` → `recentTools` fallback and sanitizes persisted details for `render.ts`. The overview, the overlay store and the tool renderers read the same rules instead of three copies. Behaviour is unchanged.
- **The worker guard rules moved to `@hs1n/mono-guard-rules`.** `worker-guard.ts` keeps the inline extension and its wording; the pure command and path checks are shared with `mono-bash-guard`. Behaviour is unchanged.
- **The scout and reviewer bash guard shares option matching and the `find` blocked-option list with `@hs1n/mono-guard-rules`.** The shared matcher keeps the allowlist's long-prefix and short-cluster rules; the tokenizer stays separate (`docs/adr/0014`) because the allowlist rejects expansions and redirects outright, while the deny-list parser decodes quotes, escapes and ANSI-C strings, marks expansions dynamic with placeholders, and records redirects, heredocs, process substitutions and nested scripts as data.

### Added
- **The `/subagents` command.** In the TUI it opens a floating overlay with the live status of this
  session's `Agent` dispatches (phase, queue position, model, stop reason, tool calls, tokens, cost,
  elapsed, error and the last two call summaries) and the tail of the selected child's transcript;
  up/down selects, Esc closes. The overlay refreshes once a second, keeps each dispatch after the
  overview widget clears, and resets at `session_start`. Print, json and RPC modes get an error
  notification instead of an overlay.
- **A read-only `reviewer` profile.** `Agent({ subagent_type: "reviewer", … })` reviews a diff, plan,
  design or claim and returns findings with severity and evidence, plus what it verified and what
  it could not check. It has the same read-only tool allowlist, bash guard and web tools as
  `scout`; it cannot run tests. It never asks for confirmation, uses `agents.reviewer` in
  `models.json`, and shares the read-only concurrency limiter with `scout` (`maxConcurrency`,
  default 6). `defaults` now covers all three profiles. `PROFILE_NAMES` is `scout`, `reviewer`,
  `worker`.

### Fixed

- **A read-only child cannot write through git.** `git shortlog`, `git rev-list` and `git blame` accepted `--output=<file>`, so a scout or reviewer could create or truncate any file; `--output`, `--ext-diff` and `--textconv` are now blocked for every read-only git subcommand.
- **The confirm dialog shows the task as it is.** Escape sequences are removed, so a "conceal" SGR cannot hide part of a worker's task, and a task longer than the dialog says how many characters are not shown.
- **The result preview is cleaned.** A child's text loses escape sequences (an OSC 52 clipboard write, a screen clear) before the expanded preview shows it; one-line summaries also drop C1 controls and whole sequences instead of leaving `[31m`.
- **A single line over the inline budget is not dropped.** Its start is shown, cut on a character boundary, with a hint to read the spill file with `head -c`.- **The guard closes a third round of bypasses.** `bash -c -- 'git push'` and `bash -c -x '…'` now read the script after the options. More shells are checked (`ash`, `rbash`, `csh`, `tcsh`, `yash`). An exported shell function (`env 'BASH_FUNC_x%%=…' bash -c x`) and a bare `export BASH_ENV` are blocked; `HOME`, `XDG_CONFIG_HOME`, `GIT_DIR`, `GIT_WORK_TREE` and the other `GIT_*` path variables are risky assignments. A quoted glob pathspec (`git restore 'src/*'`) is blocked. `git config` now sees long-option abbreviations of `--global`/`--system`/`--file`, blocks `--rename-section`, and treats `difftool.*`, `pager.*` and `core.alternateRefsCommand` as command-running keys. A `cd` in a pipe member or background job loses the tracked folder, a background `eval` cannot move it, and `pushd +N` / `cd -` lose it. Symlinks in a path are resolved component by component, so `link/../victim` no longer collapses lexically outside the root. `rm -rf .git*` and bracket globs such as `.[!x]it` or `.[^x]it` are blocked. An unquoted `~user` prefix is denied; a quoted `~user` prefix is a literal path. Shell script paths are normalized before the stdin check (`/tmp/../dev/stdin`). `xargs` treats `--eof`/`--replace`/`--max-lines` as optional-value options like GNU xargs. `find -O3 <path>` checks the path, and `find -files0-from` is blocked. The scout bash guard blocks `git cat-file --filters`, `--textconv` and allows `git branch -av`.
- **The scout bash guard blocks variable expansion.** `$VAR`, `${…}`, `$'…'` and `$"…"` outside single quotes are blocked, so `find . $x`, `git log $'--output=out'` and `printf -v x -- -delete; find . $x` no longer write files. Single-quoted `$(…)` and backticks stay literal, `#` comments are respected, and `printf -v` is blocked.
- **The worker guard closes more bypasses.** Brace expansion (`{rm,-rf} /`), wrapper options the guard cannot parse (for example `env --chdir`, `env -S`), glued shell options and `-o pipefail -c`, a pipe into a compound command (`curl … | (bash)`, `curl … | if …`), `source` of stdin file descriptors (`/dev/fd/0`, `/proc/self/fd/0`), `xargs` long options with values, `rm` long-option abbreviations (resolved to the full option, so `rm --recursiv -f /` is `--recursive`) and any `rm` outside the project root or into `.git/`, git pager global options (`git -p`), more command-running git config keys and config writes with `--global`/`--system`/`--file`, `git checkout -fq`, dynamic checkout/restore paths, `busybox` applets, `BASH_ENV`/`PATH`-style assignments, `sudoedit`/`run0`, and `find` start paths outside the project, `-delete` and `-fprint…`/`-fls` are now blocked.
- **The guard closes a second round of bypasses.** A shell option value (`bash -o pipefail`, `bash --rcfile foo`) is no longer read as the script file, so a pipe or heredoc into it is blocked; a shell reads stdin through `/dev/fd/0`, `/proc/self/fd/0` and `/dev/stdin` and a dynamic script path is blocked. `xargs` now checks its target with the same rules and denies a `busybox` target; `busybox --install` is blocked. A `git config` write with `-C`, `--git-dir` or `--work-tree`, and `git config --unset-all`, are blocked. A `git checkout` or `restore` with a glob pathspec is blocked. A `cd` inside a pipe member or a background job drops the tracked folder, so a later relative path fails closed. A word that only starts with `GIT_CONFIG` as a plain argument (`echo GIT_CONFIG_COUNT=1`) no longer blocks. `rm $VAR` now says it cannot resolve the path. The scout bash guard allows `git branch --list <pattern>`. A model-resolution error carries `durationMs`, a non-finite `toolCalls` falls back, an `abort()` rejection is caught, and the smoke prompt has no stray quote.
- **A guard that fails to load fails closed.** The child never starts without its bash or worker guard; the dispatch returns an error instead.
- **A child prompt that starts with `/` is sent as text**, not run as an extension command (`expandPromptTemplates: false`).
- **A failed child no longer keeps a transcript path that was never written.**
- **The overview keeps a final phase on a partial update**, instead of turning the entry back to `running`.
- **Tool summaries stay on one line and never leak file contents.** Paths and URLs are sanitized, unknown tools show only a safe argument, and truncation is by code point so an emoji is never split.
- **`confirmWorker` checks an already-aborted signal first**, and a dialog that throws is an error result, not a user decline.
- An expanded error result shows its error line once. A throwing queue listener no longer leaks a waiter or loses a limiter slot. An aborted dispatch returns before config or model resolution. Running usage also counts `toolResult` usage.
- **The worker guard blocks more ways around its rules.** These now block: `git --config-env` with an `alias.*`, `include.*`, `includeIf.*` or `core.hooksPath` key; an unquoted `~user` path; `/dev/fd/../…`; an `rm` argument the guard cannot read (`rm $FLAGS /`); `function` and `coproc`; `setsid git push`; `xargs env rm …`; `find -exec git push`; and a write through a broken symlink that points out of the project. A file whose name starts with `..` inside the root is no longer refused.
- **The scout bash guard blocks GNU long-option abbreviations.** `sort --out=…` and `git diff --out=…` are blocked like `--output`.
- A result row shows only the first line of a multi-line error. `formatTokens` formats 999,999 as `1M tok`, not `1000k tok`.

### Removed
- **BREAKING: the brief feature is gone.** These parts no longer exist: the `brief` parameter of `Agent`, the `.mono/briefs/` directory, the event bus channel `mono-subagent:brief-dirs`, the exports `BRIEF_DIRS_EVENT` and `BriefDirsRequest`, the `brief` field of `AgentToolDetails`, and the `agents.<brief>` entries in `models.json`. `subagent_type` is now required, and Pi rejects a call without it. If a call has `subagent_type` and an old `brief`, the tool ignores `brief` and gives no message. The tool also ignores an `agents` key that is not `scout` or `worker`. Migration: call `Agent` with `subagent_type`, and put the text of the brief in `prompt`.
- **BREAKING: the command `/mono-models` is gone.** It was part of `rpiv-pi`. Migration: edit `~/.config/mono-pi/models.json` by hand. This package still reads that file at each dispatch.

### Changed
- **The README is a front page again (150 lines or fewer).** Reference material moved to `docs/configuration.md`, `docs/worker-safety.md`, `docs/transcripts.md` and `docs/development.md`.
- **The profile prompts say `parent agent`** instead of `orchestrating agent`. The worker prompt says to stay inside the project root and to report that the parent must push.
- Error hints name the real `models.json` path, honoring `XDG_CONFIG_HOME`. `package.json` records the upstream contributor entry.
- The overview widget has colors from the Pi theme. It has the look of the todo overlay: a `●` head line and tree branches. The tool row uses the same phase colors, and a queued call is now dim.
- The unknown-model error names the `models.json` path, not the deleted `/mono-models` command.

## [4.0.0] - 2026-12-14

### Changed
- **BREAKING: a `worker` asks the user before it starts.** The new `models.json` key `confirmWorker` is `"ask"` (the default), `"allow"` or `"deny"`. With `"ask"`, the TUI shows the description and the task in a dialog with the answers Yes, "Yes, for this session" and No. No or Esc is an error result, and no child starts. "Yes, for this session" lets every worker start without a question until the next `session_start`, and closes the other open worker dialogs with a yes. **Without an interactive UI (`pi -p`, json or RPC mode), `"ask"` returns an error result.** The error tells you to set `"confirmWorker": "allow"`. Migration: for unattended runs, add `"confirmWorker": "allow"` to `~/.config/mono-pi/models.json`. A scout never asks.
- **BREAKING: This package requires Pi 1.8.0 or newer.** The peer ranges for the Pi host packages are now `>=1.8.0`. A child session no longer gets the `modelRegistry` option. Pi 0.80.7 and older used that option. Pi 1.8.0 ignores it.

### Security
- **The worker guard closes three ways around `git push`.** `$'git' push`: the guard now decodes `$'…'` strings the way bash does (and reads `$"…"` as a plain string). `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p …`: a `GIT_CONFIG_*` variable in any command is blocked. `git config alias.p push && git p`: a `git config` write of `alias.*`, `include.*`, `includeIf.*` or `core.hooksPath` is blocked, and so is `git -c` with those keys. A redirect, `tee`, `edit` or `write` into `.git/` is blocked too.
- **The worker guard.** Each `worker` child loads an inline extension that blocks a call before it runs: `git push`; `git reset --hard`; `git clean -f`; `git checkout -f`; a checkout or restore of the whole tree; `git -c alias.…`; `sudo`, `doas`, `su` and `pkexec`; a recursive `rm` of `/`, `~`, the project root, a path outside the root, a path with `..`, a bare `*` in the root, or a path it cannot resolve; a pipe into a shell or `eval`; a shell with a process substitution; a redirect or `tee` outside the project (the system temp folder and `/dev/null` are allowed); `xargs` with `rm`, `git`, a shell or `sudo`; and `edit` or `write` outside the project root. It checks the commands inside `$(…)`, backticks, groups, `sh -c` and heredocs fed to a shell, follows `cd`, and resolves paths through symlinks. A command it cannot parse is blocked. Set `"workerGuard": false` in `models.json` to turn it off.
- **A project brief cannot change the profile of a registered brief.** A cloned repository could put `diff-auditor.md` with `profile: worker` in `.mono/briefs/`. That gave a read-only brief write access. Now such a file blocks the name. The call returns an error that names the file and both profiles. A project brief with a new name can still use either profile.

### Fixed
- A project brief file that is not valid blocks its name. Before, the bundled brief with the same name ran, and the user saw no error. Now the call returns an error that names the file and the problem.
- The tool reads `.mono/briefs/` in the project root. The project root is the nearest directory at or above `cwd` with `.git`. Before, the tool read only `cwd`.
- The tool no longer reads `.rpiv/briefs/`. Only `.mono/briefs/` holds project briefs.
- A frontmatter `name` that YAML reads as a number, such as `name: 2024`, now matches the file `2024.md`.
- A blank `brief` returns an error, also with `subagent_type`. Before, the call ran with no brief. `details.brief` holds the trimmed name.

### Removed

- **BREAKING: the old `rpiv` names are no longer read (4.0.0).** The config in `~/.config/rpiv-pi/` is not read. Migration: run `mv ~/.config/rpiv-pi ~/.config/mono-pi`. At session start, rpiv-pi shows one notice for each old `~/.config/rpiv-*` or `.rpiv/` path that has no `mono` counterpart.

### Added
- **`npm run smoke:subagent`.** It runs the package in the real Pi CLI with a scripted faux model (`smoke/provider.ts`, `smoke/run.mjs`), with no API key: the confirm modes, each guard scenario against a bare remote, a control run with the guard off, and the scout's json updates.
- **The running view shows what a child does.** Each running update has `details.recentCalls`: the last 5 tool calls as one-line summaries, such as `bash: git log -5` or `edit: src/foo.ts`. A summary is at most 80 characters. `edit` and `write` show only the path, never file contents. `recentTools` stays. The running row shows the summaries.
- **The transcript path during the run.** As soon as the child session exists, the running updates carry `details.transcriptPath`, and the running row shows it, so you can `tail -f` the file.
- **Live tokens and cost.** The running updates carry the child's tokens and cost so far, summed from each assistant message. The running row and the widget show them. The widget's head line shows the total of the batch. The final result line shows the tokens, the cost and the duration.
- **Live overview of the children.** In the TUI, a widget shows one line for each `Agent` call in flight. The line starts with a status mark, the phase, the profile and the brief. Then come the description, the tool call count and the elapsed time. The widget goes 5 seconds after all calls finish, or when the parent turn ends. Print, json and RPC mode show no widget.
- **Child transcripts.** Each child writes a normal Pi session file to `<agentDir>/subagents/<parent-session-id>/`. `AgentToolDetails.transcriptPath` holds the path, and the expanded result row shows it. At session start, the tool deletes transcript files older than 14 days. Set `"subagentTranscripts": false` in `models.json` to turn transcripts off.
- **The orchestrator sees the available briefs.** Before each run, a `before_agent_start` handler adds one rule per brief to the `Agent` tool's guidelines. A rule gives the name, the profile and the description. Thus the model can find a project brief. A session without the `Agent` tool does not get the list.
- **Model per brief.** An `agents` key in `models.json` that is not a profile name is a brief override. The child's model and thinking come from `agents.<brief>`, then `agents.<profile>`, then `defaults`, one field at a time. A field that no layer sets comes from the parent. Thus a brief entry with only `thinking` keeps the profile's model. `details.model` shows the model that the child used.
- **`Agent({ brief })`: a named brief sets the profile.** A brief is a markdown file with YAML frontmatter (`name`, `profile`, `description`) and a playbook body. The tool adds the body to the child's system prompt, after the profile prompt, under `# Brief: <name>`. The child no longer reads the brief file. `subagent_type` is now optional.
- **Three calls return an error result and start no child:** a call with no `brief` and no `subagent_type`; a `subagent_type` that differs from the brief's profile; an unknown brief. The unknown-brief error lists each available brief with its description.
- The TUI rows show the brief name, for example `✓ scout · scope-tracer · trace scope`. `AgentToolDetails` has a `brief` field.
- **Brief registry.** At each brief call, the tool reads two sources. A later source wins by name. First come the directories that other extensions offer on the Pi event bus channel `mono-subagent:brief-dirs`. Then comes `.mono/briefs/` in the project. An extension offers a directory with `pi.events.on("mono-subagent:brief-dirs", (req) => req.dirs.push(dir))`. The tool asks at dispatch time, so the load order of the extensions does not matter.
- Initial package. An `Agent` tool with two profiles that replaces the `@tintinweb/pi-subagents` dependency. `scout` finds facts and checks claims (read-only, with web search when `@hs1n/rpiv-web-tools` is installed). `worker` makes changes and runs tests. Each call runs in an in-memory child session with the profile's tool allowlist and profile prompt. The model is `agents.<profile>` → `defaults` in `models.json`, else the parent's.
- `scout` loads a bash guard: a `bash` command that is not on a read-only allowlist (read-only git subcommands, `ls`, `cat`, `grep`, `find` and similar) is blocked. Test runners are blocked too.
- Scouts run in parallel, up to `maxConcurrency` (default 6). Workers run one at a time in their own queue, so two workers never change the working tree at the same time.
- Progress updates: a waiting call reports phase `queued` and the number of calls ahead of it, and a new update when that number changes. A running call reports phase `running`, its tool call count and its last 5 tool names. The final result has phase `done`, `error` or `aborted`.
- The `Agent` tool draws its call and result rows in the TUI (`render.ts`).
- At session start, if another extension's `Agent` tool shadows this one, the user sees an error that names the fix: `pi remove npm:@tintinweb/pi-subagents`.
- An aborted call stops before it waits for a slot, loads resources, creates a session or calls the model. A call that is aborted while it waits for a slot leaves the queue and never starts.
- Waiting calls start in arrival order (FIFO), and a raised `maxConcurrency` starts more waiting scouts at once.
- A child that stops at its output token limit (`stopReason: "length"`) returns an error result with the partial text, not a success.
