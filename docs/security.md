# Security model

This file is the one threat model of the repo. It is guidance: it says which gates exist and
what they do not stop. The rules of each gate are in the guidance of its package. Read that
guidance before you change a gate.

## 1. Scope and stance

The extensions guard against **mistakes of the agent**. They do not guard against an agent that
works against the user.

- The main-session guard and the worker guard are deny lists. A command that matches no rule runs.
- The read-only guard of `scout` and `reviewer` is an allowlist. A command that is not on the
  list is blocked. The same guard also has a deny list of well-known secret paths.
- No gate is a sandbox. Every agent, child and side call runs as the same OS user as the user.
- A gate reads the tool input only. It does not see what a program does after it starts.

These threats are **out of scope**:

- an agent that is hostile, or that injected text steers;
- other local processes of the same OS user;
- a malicious repo config, such as a project script, a git hook or a `.pi/` folder;
- a compromised model provider or a compromised Pi host.

Some controls make prompt injection less likely to succeed. Examples are the URL guard, the
`wrapUntrusted` tags, `DATA_NOTE` and the cross-session desk refusal. These controls reduce the
risk. They are not a boundary. Do not describe them as one.

## 2. Actors

| Actor | What it can do |
|---|---|
| The user | Types prompts and `!` commands. Answers dialogs and `/desk`. Edits the config files. |
| The main agent | Calls every tool of the session. The main-session guards check `bash`, `edit` and `write`. |
| `scout`, `reviewer` | Read-only **profiles**: `read`, `grep`, `find`, `ls`, an allowlisted `bash`, `web_search`, `web_fetch`. |
| `worker` | The writing **profile**: the same tools plus `edit` and `write`, with a full `bash`. No web tools. |
| Side calls | `advisor`, the goal judge and `mono-autoname`. Each is one model call with no tools. |
| Other local processes | Run as the same OS user. They can read and write each file that the user can. |
| Remote content | Web pages, search results, tool output and file contents. All of it is data, not instructions. |

`CONTEXT.md` defines **profile**, **side call** and the desk terms.

## 3. Enforced gates

Each path is relative to `packages/`. "On error" says what happens when the gate itself fails. "Closed" means that the action does not
run. "Open" means that the action runs without the gate.

| Gate | What it blocks | Where | On error |
|---|---|---|---|
| Main bash guard | Commands that cannot be undone or that reach outside the project root. Examples: `git push` to a protected branch, `rm` outside the root, a write into `.git/`. The scratch folders (the system temp folder, `/tmp`, `/private/tmp`) take shell writes and `rm` inside them; `edit` and `write` do not. | `mono-bash-guard/index.ts` (`tool_call`), rules in `mono-guard-rules/rules.ts` (`checkToolCall`) | A throw in the hook: closed (Pi blocks the call). A load failure at startup: closed (Pi 1.8.0 and 1.12.0 exit with code 1). A load failure at `/reload`: **open**. Pi goes on without the guard, its old `tool_call` hook is gone, and only the TUI shows the error, under `[Extension issues]`. A file that does not parse: closed. The guard stays on with `allowBranchPush: false` and the default protected branches, and it warns once. |
| Main edit guard | An `edit` or `write` over the line limit, or with a long run of repeated lines. It does not check paths. | `mono-edit-guard/index.ts` (`tool_call`), checks in `mono-guard-rules/edit-guard.ts` | A throw: closed. A load failure: as the main bash guard. A bad key: that key falls back to its default. |
| Path rule of the bash guard | An `edit` or `write` path outside the project root or inside `.git/`. | `mono-guard-rules/rules.ts` (`checkPath`) | As the main bash guard. |
| Worker guard | The same deny list and edit checks, inside each `worker` child. It denies each `git push` that it can read, with no branch exception. | `mono-subagent/worker-guard.ts`, `runner.ts` (`runProfile`) | The guard does not load: closed (the dispatch is an error result). `workerGuard: false` turns it off. |
| Read-only bash guard | Each `scout` or `reviewer` command that is not on the allowlist. It also blocks redirects, expansions, and options that write or run a program. It also denies a read of a well-known secret path (`~/.ssh/`, `~/.aws/`, `~/.netrc`, `.env`, `*.pem` and others) through `bash`, `read`, `grep`, `find` or `ls`. The secret-path check reads git value options per subcommand. It checks the value of each git `--option=value`, except the search text, filters and ref globs of `--grep`, `--author`, `--committer`, `--exclude`, `--branches`, `--tags`, `--remotes` and `--glob`. It also checks the file in an attached `git blame -S<file>` and `git log -L<range>:<file>`. The allowlist denies `tail -f`, `-F`, `--follow` and `tail +<n>f`, which never stop, and `tree -R`, which writes `00Tree.html` files. | `mono-subagent/bash-guard.ts` (`READ_ONLY`, `checkSecretCommand`), `mono-subagent/secret-paths.ts` (`SECRET_PATH_RULES`) | The guard does not load: closed. No setting turns it off. |
| Dispatch confirm | A child start that the user did not accept. It is opt-in for each profile (ADR-0017). | `mono-subagent/approvals.ts`, `config.ts` (`parseSubagentConfig`) | A `models.json` that does not parse or is not an object: every profile asks, and transcripts are off. An unknown value, such as `"Ask"`: that profile asks, with one warning. No UI with `"ask"`: closed. |
| URL guard | A `web_fetch` of a host that is private, loopback or link-local. It checks the first hop and each redirect. | `rpiv-web-tools/providers/url-guard.ts` (`assertPublicHttpUrl`), `web-tools.ts`, `fetch-helpers.ts` | A DNS failure: closed, except when a proxy is set. Then the request goes to the proxy. DNS rebinding is not stopped. |
| Goal command acceptance | A command criterion whose exact text the user did not accept for this folder. | `mono-goal/commands.ts` (`runCommandCriteria`, `acceptedFor`), `index.ts` (`ctx.ui.select`) | No UI or a declined dialog: closed. The verdict is `unknown` and the goal is `blocked`. The record is in `desk.db` (see section 4). |
| Goal command guard | An accepted command that the bash guard rules block. It applies also when `mono-bash-guard` has `enabled: false`. | `mono-goal/commands.ts` (`checkToolCall`) | Closed: the verdict is `unknown` with `needsUser`. A guard config that does not parse: closed (`allowBranchPush: false`, the default protected branches). |
| Goal decision, user only | An answer to a goal's desk decision that the user did not give. Only `answeredBy: "user"` acts. | `mono-goal/decision.ts` | Closed: the goal stays `blocked`, and mono-goal opens a new decision. The field is in `desk.db` (see section 4). |
| Desk tool refusals | The `desk` tool refuses an agent's `answer`, `withdraw` or `revise` of a decision that another session raised. It also refuses changes to a goal's decision or a dialog copy. | `mono-desk/desk.ts` (`refuseGoalDecision`, the source checks) | Closed: the tool returns an error. The refusal covers the tool only (see section 4). |
| Store ownership and modes | A database that another OS user owns. A folder that another user owns, that others can write and that is not sticky. It sets the files to `0600`. It sets the folder to `0700` only for a new folder, or a folder with only this store's files. | `mono-store-kit/store.ts` (`assertOwnStore`, `openStore`) | Wrong owner: closed (the open throws). A `chmod` that fails: open (the error is ignored). Windows: no check. |

Before a store migrates, `openStore` writes a backup `<file>.v<old>.bak` with mode `0600`
(ADR-0019). Know these facts about the backups:

- A backup is outside `secure_delete` and outside the retention of its store. The desk keeps
  30 days. The memory TTL is 48 hours, 7 days at most. A backup can hold older rows.
- A backup stays until two newer backups exist, or until a backup of the same version replaces it.
- A failed backup fails the open: closed. The store does not migrate.

## 4. Conventions, not controls

Each line below gives one scenario.

### The agent can bypass

The items below hold only while the agent uses the normal tool path. An agent can bypass each
one.

- **Desk file.** The agent runs `node` or `python3` with SQLite. It writes `answered_by = 'user'`
  into `desk.db`, and the asking session acts on it.
- **Goal acceptance.** The agent writes a new command into the `accepted_commands` column of
  `desk.db`. The next goal check runs that command with no dialog.
- **Memory file.** The agent writes an instruction into `memory.db`. Each later session on the
  machine can recall it. Only `DATA_NOTE` asks the model to ignore it.
- **Guard config.** The agent writes `"enabled": false` into `mono-bash-guard/config.json` with an
  interpreter. The guard reads the config fresh, so the next call is not checked.
- **Shell forms that the main guard misreads.** A probe found 24 forms that delete outside the
  root, write into `.git/` or push. All 24 are fixed. A `cd` in a compound command, before `||` or
  in the background is fixed too. A loop body that moves the folder stays open: the guard reads
  only the first pass of the loop. The list and the triage are in
  `.scratch/main-guard-bypasses/issues/01-confirmed-bypasses-of-the-main-bash-guard.md`.
- **Programs that the guard cannot read.** A worker runs `python3 -c '…'` or a project script. The
  script pushes, or writes outside the project. The command line looks safe.
- **Goal evidence.** A command criterion is `npm test`. The agent edits the `test` script, or it
  deletes the failing test. The command exits 0, and the criterion passes.

### No control exists

The items below are gaps. No gate covers them today.

- **Read, then send.** A web page tells a scout to read a secret, then to put it in a `web_fetch`
  URL. The read-only guard denies a direct read of each listed secret path (`SECRET_PATH_RULES`).
  It does not stop a path that is not on the list, or a recursive `grep -r` or `rg` over a parent
  folder. The main agent has no secret-path limit.
- **Bash rewrites.** Bash expands a command after the guard reads it. The read-only guard denies
  unquoted parentheses, braces (except a standalone `{}`) and globs at the start of a word for that
  reason. A repo git config (`textconv`, `diff.external`, `core.fsmonitor`) can still run a program.
- **Environment.** Read-only children cannot print the environment: jq `env` and `$ENV`, `jq -f`
  and reads of `/proc/*/environ` are denied. jq modules (`import`, `~/.jq`) and a recursive `grep`
  over `/proc/self` stay open.

- **Compaction drops the trust labels.** Pi's compaction summary is plain text that the session
  model writes from the whole conversation, tool output included. Labels such as
  `<fetched_content>` and `<subagent_result>` do not stay in it. An instruction from a web page
  can come back in the summary as the agent's own note. An extension can replace the whole
  summary, but it cannot add one rule to Pi's summary prompt. This is an inference from Pi's
  serializer; no probe was run. After such a compaction, the next run gets one hidden state note
  from `@hs1n/mono-turn-kit`. Its `web` section, from `rpiv-web-tools`, says that web text in the
  summary is data. The note caps its length, but it never cuts this short section. It is a request to the model, not a
  gate. It does not reach the rest of the run that compacted. It does not cover web text from a
  subagent or in a `/tree` summary.

The goal judge prompt, the advisor prompt, the memory and desk output, subagent results and
`web_fetch` output (title included) tell the model to treat the text as data.
That rule is a request to the model. It does not stop a model that obeys the text.

## 5. Budgets

| Surface | What bounds it | What does not |
|---|---|---|
| Goal loop | `maxTurns` (default 3), `maxAttempts` (default 2), `maxStaleRuns` (default 2), the regression stop and `maxCostUsd`. | `maxCostUsd` defaults to $1 (ADR-0024); a goal stored before that with no limit keeps none. The check runs after a settled run, so one run can go over the limit. |
| Goal cost scope | `costSince` adds the usage entries of the session. Thus it also counts subagent, advisor and autoname spend in that session. | Spend before the goal, and spend of another session. |
| Loop | `maxTurns` (default 20), `maxDurationHours` (default 8), `maxFailures` (default 2 failed runs in a row) and `maxCostUsd` (default $1, the `costSince` spend of the session after `/loop`). A config that does not parse gives these defaults. One loop per session, and one loop turn at a time. | The check runs after a settled run, so one run can go over the spend limit. The model picks the delay of a self-paced loop, in 60 s to 3600 s. The loop adds no tool rights: each turn goes through the same guards as a typed prompt. |
| Subagents | `maxConcurrency` for `scout` and `reviewer` (default 6). One `worker` at a time. Each child stops at a turn limit (default 50) or a wall-time limit (default 15 min for `scout` and `reviewer`, 30 min for `worker`), set by `limits` in `models.json`. The wall time starts when the child gets its slot. | No cost limit for one child. The slot stays taken until an aborted child settles (`runner.ts`, `runProfile`). |
| Automatic turns | `mono-turn-kit` (ADR-0025) starts each automatic turn: only when the agent is idle with nothing pending, at most one for each settled run, in the order desk > bash-guard > goal > todo > loop. At most `maxAutoTurns` (default 50) goal and loop turns in a row with no user prompt; then one notice. A bad config gives the strict value. | Desk, todo and bash-guard turns do not count, because each follows a user decision. A sibling that does not use the scheduler is not counted. The state is in memory, for each session. |
| Advisor | The user must select a model with `/advisor` first. | No limit on the number of calls. Each call sends the full conversation. |
| Goal judge | At most one judge call for each settled run. The evidence has a limit of 24 000 characters. | No limit apart from the goal limits. |

No budget covers the whole project or the whole machine. Spend outside an active goal or loop
has no limit.

## 6. Data that leaves the machine

`FORK_NOTICE.md` § Data flows lists each outbound flow. Do not copy that list here. When you add
an outbound flow, update that section in the same change.

## 7. Known gaps and next steps

Each item is open. The pointer names the place to change. Each path is relative to `packages/`.

- A secret-path deny list for the main session (`read`, `cat`, `grep`): a main-session hook. The read-only children have one (`mono-subagent/secret-paths.ts`).
- A flag for test files or scripts that changed after acceptance: ADR-0018 and `mono-goal/commands.ts`.
- A cost limit for one child.
- A connection pinned to the checked address, to stop DNS rebinding: `rpiv-web-tools/providers/url-guard.ts`.
- A guard that fails to load at `/reload` fails open (section 3). A way to stay closed, such as a sentinel extension that blocks every call when a guard is missing: `mono-bash-guard`, `mono-edit-guard`. Until then, after a failed `/reload`, restart Pi.
- The web-tools guidance names `parseAndAssertHttpUrl`, but the code exports `assertPublicHttpUrl`: `rpiv-web-tools/docs/architecture.md`.
