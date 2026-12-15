# @hs1n/mono-subagent

A lightweight `Agent` tool for Pi with exactly two profiles: `scout` finds facts
and checks claims, and `worker` makes changes. It replaces
`@tintinweb/pi-subagents`.

```
Agent({ subagent_type: "scout", description: "locate config loaders", prompt: "..." })
Agent({ brief: "scope-tracer", description: "trace scope", prompt: "..." })
```

Give `brief` or `subagent_type`. A brief sets the profile (see [Briefs](#briefs)).
This repo ships no briefs. `scope-tracer` and `diff-auditor` are example names in this README.

| Profile | Does | Tools |
|---|---|---|
| `scout` | investigate, locate, analyse, research the web; review and verify claims with evidence | read, grep, find, ls, bash, web_search, web_fetch* |
| `worker` | carry out a planned change, or fix the findings of a review; run tests | read, grep, find, ls, bash, edit, write |

\* `web_search` / `web_fetch` only when `@hs1n/rpiv-web-tools` is installed.

`scout` is read-only. It has no `edit` or `write` tool, and a guard
(`bash-guard.ts`) blocks each `bash` command that is not on a read-only allowlist.
The allowlist has `git log`, `git show`, `git diff` and other read-only git
subcommands, plus `ls`, `cat`, `grep`, `rg`, `find`, `head`, `tail`, `wc` and a
few more. The guard also blocks redirection to a file, command substitution and
a variable assignment before a command. It blocks the options that write or
run a program, for example `find -delete`, `sort -o` and `git diff --output`. Test
runners, linters and build tools are blocked, because they run project code,
which can write files. A scout cannot run tests. Use `worker` to run tests.

## Behaviour

- Each call runs in a fresh child session. The child sees only
  `prompt`, plus the project's context files (`AGENTS.md`). It loads no skills,
  and no extension except the ones its profile names, so it cannot dispatch
  another subagent.
- Several `scout` calls in one assistant message run in parallel, at most
  `maxConcurrency` at a time (default 6).
- `worker` calls run one at a time, in arrival order. Two workers never change
  the working tree at the same time. A worker has its own queue. It does not
  take a scout slot. Scouts can run while a worker runs.
- While a call waits for a slot, the tool sends a progress update with phase
  `queued`. The update gives the number of calls ahead of it, for example
  `scout: waiting for a slot (2 ahead)`. It sends a new update when that number changes. While the child
  runs, each update has phase `running`, the tool call count, the tokens and
  cost so far, and the last 5 tool calls as one-line summaries such as
  `bash: git log -5` or `edit: src/foo.ts` (at most 80 characters; `edit` and
  `write` show only the path, never file contents). As soon as the child exists,
  the updates also carry its transcript path, so you can `tail -f` it.
- The final result row shows the model, the tool call count, the tokens, the
  cost and the duration.
- The tool returns the child's final message. An aborted or failed child
  returns an error result. A child that stops at its output token limit returns
  an error result with its partial text.
- There are no named agents. A specialised task is a profile plus a prompt,
  or a brief plus a prompt.

## Overview of parallel children

In the TUI, a widget above the editor shows the calls in flight. Each call has
one line. The line starts with a status mark, the phase, the profile and the
brief. Then come the description, the tool call count, the tokens and cost so
far, and the elapsed time. A running call gets a second line with its latest
tool call. The head line gives the total tokens and cost of the batch. For example:

```
● Agents: 1 running, 1 queued, 1 done · 21k tok · $0.09
├─ ▸ running scout · scope-tracer · trace auth · 4 tools · 12.4k tok · $0.03 · 1m 05s
│            → bash: git log -5 -- src/auth
├─ … queued  scout · find tests · 0 tools · 3s
└─ ✓ done    worker · fix bug · 1 tool · 8.6k tok · $0.06 · 12s
```

The marks are `…` queued, `▸` running, `✓` done, `✗` error and `⊘` aborted.
The colors come from the Pi theme: queued is dim, running and aborted use the
warning color, done uses the success color, and error uses the error color. The
head mark is `●` while calls are in flight, and a dim `○` when all are finished.
The elapsed time updates each second. When all calls are finished, the widget
stays for 5 seconds and then goes. It also goes when the parent turn ends. In
print, json and RPC mode, there is no widget.

## Transcripts

Each child writes its transcript to a normal Pi session file (JSONL):

```
<agentDir>/subagents/<parent-session-id>/<timestamp>_<child-session-id>.jsonl
```

`<agentDir>` is the Pi agent directory, `~/.pi/agent` by default. The header of
the file names the parent session file in `parentSession`. The running updates
carry the path in `details.transcriptPath` as soon as the child exists, and the
running row shows it, so you can `tail -f` the file during the run. Pi writes
the file after the first message. A final result has the path only when the file
exists, so a call that stops before its prompt has none. The expanded result
row shows it.

Retention: at each session start, the tool deletes transcript files older than
14 days. It also deletes empty folders. To turn transcripts off, set
`"subagentTranscripts": false` in `models.json`.

## Briefs

A brief is a playbook that you can use again. It is a markdown file with YAML
frontmatter:

```markdown
---
name: api-auditor
profile: scout
description: Audits each HTTP handler for missing auth checks. Use before a release.
---

You are a specialist at auditing HTTP handlers. …
```

- `name` must be the file name without `.md`.
- `profile` is `scout` or `worker`.
- `description` tells the parent agent when to use the brief. Before each run,
  the tool adds one rule per available brief to the parent agent's system
  prompt: `Agent brief \`<name>\` (<profile>): <description>`. A session
  without the `Agent` tool, such as a child, does not get the list.

`Agent({ brief: "api-auditor", description, prompt })` takes the profile from
the brief. It adds the body to the child's system prompt, after the profile
prompt, under the heading `# Brief: api-auditor`. The child does not read a
file. The brief sets the scope and the output format. It does not add tools,
and the `scout` guard stays in force.

These calls return an error result and start no child:

- A call with no `brief` and no `subagent_type`.
- A call with a blank `brief`.
- A call whose `subagent_type` is not the brief's profile.
- A call that names an unknown brief. The error lists each available brief
  with its description. It also lists each brief file that is not valid.
- A call that names a blocked brief. The error names the file and the reason.
  See [Limits on a project brief](#limits-on-a-project-brief).

### Where the tool finds briefs

The tool reads the brief files at each call, so a new or changed file applies
at the next call. It reads these sources in this order. A later source wins
when two files have the same name:

1. The directories that other extensions offer. This repo ships no briefs, and
   no extension in it offers a directory.
2. `.mono/briefs/*.md` in the project root.

The project root is the nearest directory at or above the working directory
that contains `.git`. If no such directory exists, the tool uses the working
directory.

To add a brief to a project, put the file in `.mono/briefs/`. To replace a
brief that an extension offers, use the same name and the same profile. You do not have to
restart Pi. The tool does not read `.rpiv/briefs/`.

### Limits on a project brief

A cloned repository can contain project briefs. Thus two rules apply:

- A project brief must not change the profile of a brief that an extension
  offers. For example, it must not make the read-only `diff-auditor` a
  `worker`. Such a file blocks the name. A call with that name returns an
  error that names the file and both profiles. A project brief with a new name
  can use either profile.
- A brief file that is not valid blocks its name. The tool does not run an
  earlier brief with the same name in its place. A valid file in a later
  source removes the block.

### Offer briefs from an extension

An extension offers a directory on the Pi event bus. It must not import this
package. At each brief call, the tool emits a request on the channel
`mono-subagent:brief-dirs`. Each listener adds its directory to the request:

```ts
pi.events.on("mono-subagent:brief-dirs", (request) => {
	(request as { dirs: string[] }).dirs.push(MY_BRIEFS_DIR);
});
```

Add the directory before the first `await` in the handler. The tool reads the
list when `emit` returns. The order in which Pi loads the extensions does not
matter, because the tool asks at each call.

## Worker safety

A `worker` can edit files and run any command. Two controls limit what it can do.

**The user confirms each worker.** Before a worker starts, the TUI asks
`Start a worker subagent: <description>?` and shows the task. The answers are
**Yes**, **Yes, for this session** and **No**. No or Esc is an error result,
and no child starts. "Yes, for this session" starts this worker and every later
one without a question until the session ends (`/new`, `/resume` or a restart
asks again); it also closes the other worker dialogs that are open, and starts
their workers. Set `confirmWorker` in `models.json`:

| Value | Effect |
| --- | --- |
| `"ask"` (default) | Ask in the TUI. **Without an interactive UI (`pi -p`, json or RPC mode), a worker call returns an error** that tells you to set `"allow"` |
| `"allow"` | Start without a question |
| `"deny"` | Refuse every worker call |

A scout never asks.

**The worker guard.** An inline extension in each worker child blocks these
calls before they run:

- `git push`, `git reset --hard`, `git clean -f`, `git checkout -f`, and
  `git checkout` / `git restore` of the whole tree (`.`, `:/`, `*`). Also a
  `git -c alias.…` option. Global options are skipped first, so
  `git -C dir push` is still a push.
- `sudo`, `doas`, `su` and `pkexec`.
- A recursive `rm` of `/`, `~`, the project root, a path outside the root, a
  path with `..`, a bare `*` in the root, or a path the guard cannot resolve
  (`$VAR`, `$(…)`).
- A pipe into a shell (`curl … | sh`) or into `eval`; a shell or `source` with a
  process substitution (`bash <(curl …)`); `eval` or `sh -c` with a script the
  guard cannot read.
- A redirect or `tee` to a file outside the project. `/dev/null`, `/dev/stdout`,
  `/dev/stderr` and the system temp folder are allowed.
- `xargs` that runs `rm`, `git`, a shell or a privilege command.
- `edit` or `write` of a path outside the project root.
- A git config write that can make git run a command: `alias.*`, `include.*`,
  `includeIf.*` and `core.hooksPath`, by `git config`, `git -c` or a
  `GIT_CONFIG_*` environment variable. Also a redirect, `tee`, `edit` or `write`
  into `.git/`.

`$'…'` strings are decoded the way bash does, so `$'git' push` is a push.

The guard also checks the commands inside `$(…)`, backticks, `( … )`,
`sh -c '…'`, `eval '…'` and a heredoc fed to a shell. It follows `cd`. Paths
resolve through symlinks. **A command that the guard cannot parse is blocked**
(for example `case … esac`, or a function definition). The project root is the
nearest folder at or above the child's `cwd` that has `.git`.

The guard is a safety net, not a sandbox. It reads the command line only, so it
does not see what a program does: `python3 -c '…git push…'`, a project script,
`mv` / `cp` / `curl -o` to a path outside the project, or `find / -delete`
still run. To turn the guard off, set
`"workerGuard": false` in `models.json`.

## Smoke test

`npm run smoke:subagent` runs this package in the real Pi CLI (`pi -p`) with a
scripted faux model (`smoke/provider.ts`): no API key, no network. Each scenario
gets a fresh HOME, a git project and a bare remote in a temp folder. It checks
the text and the files: the default `"ask"` refuses a worker without a UI,
`"deny"` refuses it, each guard scenario leaves the remote empty, and with
`workerGuard: false` the same push reaches the remote. Add `-- --keep` to keep
the temp folders; set `SMOKE_VERBOSE=1` to print the output of a failed scenario.

The TUI parts need a terminal. Run Pi in tmux with the provider, and send the
prompt `SMOKE worker-slow"`:

```bash
pi --no-extensions -e packages/mono-subagent/smoke/provider.ts \
   -e packages/mono-subagent/index.ts --model smoke/m
```

Check: the confirm dialog shows the task (Yes runs, No and Esc decline), the
prompt `SMOKE worker-ok-x2"` opens two dialogs and "Yes, for this session" in one
starts both, a later worker in the session does not ask and `/new` asks again, the
running row shows `→ bash: sleep 6 && echo slow-done`, the tokens and the
transcript path, the widget shows the same, and Esc during the run aborts.

## Conflict with another `Agent` tool

Pi keeps the first tool that an extension registers under a name. If another
extension, most often `@tintinweb/pi-subagents`, registers `Agent` first, Pi
uses that tool. At session start this package then shows an error with the fix:

```
pi remove npm:@tintinweb/pi-subagents
```

The check sees only the tool that Pi uses. If this package registers `Agent`
first, the other tool is hidden, and no error shows.

## Models

The child's model comes from the family's `models.json`
(`~/.config/mono-pi/models.json`). You edit this file by hand:

```json
{
  "defaults": "anthropic/claude-sonnet-5-5",
  "agents": {
    "scout": { "model": "anthropic/claude-haiku-5-5", "thinking": "low" },
    "worker": { "thinking": "high" },
    "diff-auditor": { "model": "anthropic/claude-opus-5-5" },
    "scope-tracer": { "thinking": "high" }
  },
  "maxConcurrency": 4
}
```

An `agents` key is a profile (`scout`, `worker`) or a brief name. A brief key
applies only to a dispatch with that brief. The order is `agents.<brief>`, then
`agents.<profile>`, then `defaults`, one field at a time. A field that no layer
sets comes from the parent session's current model and thinking level. In the
example, `diff-auditor` runs on Opus with `low` thinking. `scope-tracer` runs on
Haiku with `high` thinking. A model key that
the host does not know is an error, never a silent fallback. `maxConcurrency`
applies to scouts only; workers always run one at a time.
`subagentTranscripts` (default `true`) turns the child transcripts on or off.
`confirmWorker` (default `"ask"`) and `workerGuard` (default `true`) control
the worker; see [Worker safety](#worker-safety).
