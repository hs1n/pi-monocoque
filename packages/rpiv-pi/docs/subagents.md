# Subagents: two profiles and their briefs

Skills send work to subagents through the `Agent` tool of
[`@hs1n/mono-subagent`](../../mono-subagent/README.md). `/mono-setup` installs it. The tool has
exactly two profiles:

| Profile | Does | Writes files | Runs |
| --- | --- | --- | --- |
| `scout` | investigate, locate, analyse, research the web, and verify or review with evidence | no | in parallel, up to `maxConcurrency` (default 6) |
| `worker` | carry out a planned change, or fix the findings that it gets | yes | one at a time |

There are no named agents. A specialised job is a profile plus a **brief**: a named playbook
file. A skill gives the brief name to the `Agent` tool. The tool takes the profile from the
brief and adds the brief's text to the child's system prompt. The child does not read a file
first. The brief sets the scope and the output format that the skill parses. The profile sets
the tools and the read-only rule. For `scout`, a guard enforces that rule on `bash`. It allows
only read-only commands, such as `git log`, `git show`, `git diff`, `ls`, `cat`, `grep` and
`find`. Thus a `scout` cannot run tests or linters. See the
[mono-subagent README](../../mono-subagent/README.md).

```
Agent({ brief: "scope-tracer", description: "trace scope", prompt: "<task>" })
```

All 15 briefs run as `scout`. Each skill that dispatches lists its briefs on one line in its
**Subagent dispatch** section.

## The brief file

The 15 briefs are in `skills/_shared/briefs/`. rpiv-pi offers this directory to the `Agent`
tool when Pi loads it. Each brief starts with YAML frontmatter:

```markdown
---
name: scope-tracer
profile: scout
description: Traces the scope of a research investigation. …
---

You are a specialist at tracing the scope of a research investigation. …
```

- `name` must be the file name without `.md`.
- `profile` is `scout` or `worker`. A call that also gives a different `subagent_type` fails.
- `description` tells the orchestrator when to use the brief. The `Agent` tool lists each
  brief, with its profile and description, in the orchestrator's system prompt. If a call
  names an unknown brief, the error also lists each brief with its description.
- The text after the frontmatter is the playbook. The tool adds it to the child's system
  prompt, after the profile prompt, under a `# Brief: <name>` heading. The read-only rule of
  `scout` stays in force.

## Add a project brief

You can add your own briefs to a project, or replace a bundled brief:

1. Make the directory `.mono/briefs/` in the project root. The project root is the nearest
   directory at or above the working directory that contains `.git`.
2. Add one file per brief, for example `.mono/briefs/api-auditor.md`. Use the frontmatter above.
   The `name` must match the file name.
3. Call it from a prompt or a skill: `Agent({ brief: "api-auditor", description, prompt })`.

The tool reads the brief files again at each call, so you do not have to restart Pi. A project
brief with the same name as a bundled brief replaces the bundled brief. The tool does not read
`.rpiv/briefs/`.

Two limits keep a cloned repository safe:

- A project brief must not change the profile of a bundled brief. For example, a
  `diff-auditor` override must stay `scout`. If it does not, a call with that name fails, and
  the error names the file and both profiles.
- If a project brief file is not valid, a call with that name fails. The error names the file
  and the problem. The bundled brief does not run in its place.

## Briefs that investigate

| Brief | Purpose |
| --- | --- |
| `codebase-locator` | Finds *where* code is (files, directories, components) and ranks the most important rows. A "super grep/find/ls". |
| `codebase-analyzer` | Follows one component from end to end and reports its implementation details. |
| `codebase-pattern-finder` | Finds similar implementations and usage examples, with code snippets to use as models. |
| `integration-scanner` | The reverse-reference partner of `codebase-locator`: inbound references, outbound dependencies, config registrations, event subscriptions. |
| `scope-tracer` | Sets the limits of a research investigation. Returns a Discovery Summary and 5–10 dense numbered questions. `research` runs it first. |
| `precedent-locator` | Finds similar past changes in git history: commits, blast radius, follow-up repairs, lessons. |
| `artifacts-locator` | Finds previous research, designs, plans and reviews in `.mono/artifacts/`. |
| `artifacts-analyzer` | Examines one research topic in detail across `.mono/artifacts/`. |
| `web-search-researcher` | Researches what is only on the web. Needs [`@hs1n/rpiv-web-tools`](../../rpiv-web-tools/README.md) for `web_search` / `web_fetch`. |

## Briefs that verify

| Brief | Purpose |
| --- | --- |
| `claim-verifier` | Checks each claim against the real repository state: Verified / Weakened / Falsified, with a reason. |
| `diff-auditor` | Row-only patch auditor: `file:line \| verbatim \| surface-id \| note`, no narrative, no severity. |
| `peer-comparator` | Tags each invariant of a peer file Mirrored / Missing / Diverged / Intentionally-absent in a new parallel file. |
| `slice-verifier` | Examines a new slice before it is locked: forward references, cross-slice symbol mismatches, decision drift, atomicity. |
| `artifact-code-reviewer` | Reviews each code fence of a finalized artifact for quality, codebase fit and actionability; one severity-tagged row per finding. |
| `artifact-coverage-reviewer` | Checks that each Verification Note and Precedent entry lands in a success criterion or in code. |

No brief uses `worker` today: `implement` runs its loop in the main session. Use `worker` when
an orchestrator gives a planned change, or a list of findings to fix, to a child. Workers run
one at a time, so two workers never write the same tree at the same time. A worker can run
tests; a scout cannot.

## Models

A child gets its model and thinking level from `models.json`. The order is `agents.<brief>`,
then `agents.<profile>`, then `defaults`, one field at a time. A field that no layer sets comes
from the parent session. Thus `agents.scope-tracer: { "thinking": "high" }` keeps the model of
`agents.scout`. Set them with `/mono-models set agents <scout|worker|brief> …`. See
[models-config.md](./models-config.md).

## Overview and transcripts

In the TUI, a widget shows one line for each child in flight. The line gives the status, the
profile, the brief, the description, the tool call count, the tokens and cost so far, and the
elapsed time. A running child also shows its latest tool call, such as `bash: git log -5`. The
head line gives the total tokens and cost of the batch. The widget goes 5 seconds after the last
child finishes.

Each child writes its transcript to a Pi session file under
`~/.pi/agent/subagents/<parent-session-id>/`. The running `Agent` row shows the path as soon as
the child exists, so you can `tail -f` it. The expanded result row shows it too.
Files older than 14 days are deleted at session start. To turn transcripts off, set
`"subagentTranscripts": false` in `models.json`. See the
[mono-subagent README](../../mono-subagent/README.md#transcripts).

## Worker safety

Before a `worker` starts, the TUI asks you to confirm the task. Answer "Yes, for this session" to
stop the questions until the session ends. **Without an interactive UI
(`pi -p`, json or RPC mode), a worker call is an error** until you set `"confirmWorker": "allow"`
in `models.json`. `"deny"` refuses every worker.

Each worker also runs with a guard. It blocks `git push`, `git reset --hard`, `git clean -f`, a
checkout or restore of the whole tree, `sudo`, a recursive `rm` outside the project (or of the
root itself), a pipe into a shell, and writes outside the project root. It blocks a command it
cannot parse. Set `"workerGuard": false` to turn it off. The full list is in the
[mono-subagent README](../../mono-subagent/README.md#worker-safety).

## Upgrading from the named agents

Earlier versions copied 15 agent files into `~/.pi/agent/agents/` (tracked by
`.mono-managed.json`) for the third-party `@tintinweb/pi-subagents` dispatcher. Nothing reads
them now. `/mono-setup` removes the dispatcher from `settings.json`; run
`pi remove npm:@tintinweb/pi-subagents` to free the disk.

The first session start after the upgrade removes the old agent files one time. It reads the
manifest (`.mono-managed.json`) in `~/.pi/agent/agents/` and
in the project's `.pi/agents/`. It deletes each listed file whose content still has the
recorded hash, then deletes the manifest. An empty project `.pi/agents/` is removed too. A file
that you changed stays, and one notice names it; delete it when you no longer need it. Files
that the manifest does not list, such as your own agents, are never touched.

To move your `models.json` from the named agents to the profiles:

1. Find each `agents.<name>` key, such as `agents.codebase-locator`. If the name is a current
   brief, the key now sets the model of each dispatch with that brief. Keep it, or remove it.
   Session start warns about a key that names no profile and no brief.
2. Move the model of each read-only agent (locators, analyzers, reviewers, verifiers) to
   `agents.scout`.
3. To set a model for `worker` dispatches, add `agents.worker`. If you do not, `defaults` applies.
4. Remove the keys that you do not need. `/mono-models unset agents <name>` accepts a profile
   or a brief name. For other names, edit the file.
