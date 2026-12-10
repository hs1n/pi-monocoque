# Subagents: four PDCA roles and their briefs

Skills send work to subagents through the `Agent` tool of
[`@hs1n/mono-subagent`](../../mono-subagent/README.md). `/mono-setup` installs it. The tool has
exactly four roles, one per step of a Plan-Do-Check-Act loop:

| Role | Does | Writes files |
| --- | --- | --- |
| `plan` | investigate and decide: locate, analyse, trace precedent, research the web | no |
| `do` | carry out a planned change | yes |
| `check` | verify: review artifacts, audit diffs, test claims against code | no |
| `act` | fix what `check` found, lock in what worked | yes |

There are no named agents. A specialised job is a role plus a **brief**: a playbook file under
`skills/_shared/briefs/` that the dispatch prompt tells the child to read first. The brief sets
the scope and the output format that the skill parses; the role sets the tools and the
read-only rule. For `plan` and `check`, a guard enforces that rule on `bash`: it allows only
read-only commands, such as `git log`, `git show`, `git diff`, `ls`, `cat`, `grep` and `find`.
Test runners are blocked. See the [mono-subagent README](../../mono-subagent/README.md).

```
Agent({
  subagent_type: "plan",
  description: "trace scope",
  prompt: "Read ${SKILL_DIR}/../_shared/briefs/scope-tracer.md first and follow it as your brief.\n\n<task>"
})
```

## Briefs for the `plan` role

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

## Briefs for the `check` role

| Brief | Purpose |
| --- | --- |
| `claim-verifier` | Checks each claim against the real repository state: Verified / Weakened / Falsified, with a reason. |
| `diff-auditor` | Row-only patch auditor: `file:line \| verbatim \| surface-id \| note`, no narrative, no severity. |
| `peer-comparator` | Tags each invariant of a peer file Mirrored / Missing / Diverged / Intentionally-absent in a new parallel file. |
| `slice-verifier` | Examines a new slice before it is locked: forward references, cross-slice symbol mismatches, decision drift, atomicity. |
| `artifact-code-reviewer` | Reviews each code fence of a finalized artifact for quality, codebase fit and actionability; one severity-tagged row per finding. |
| `artifact-coverage-reviewer` | Checks that each Verification Note and Precedent entry lands in a success criterion or in code. |

No brief uses `do` or `act` today: `implement` runs its loop in the main session. The roles are
there for an orchestrator that hands a planned change, or a list of check findings, to a child.

## Models

A child runs on `agents.<role>` → `defaults` from `models.json`, else on the parent session's
model and thinking level. Set them with `/mono-models set agents <plan|do|check|act> …`. See
[models-config.md](./models-config.md).

## Upgrading from the named agents

Earlier versions copied 15 agent files into `~/.pi/agent/agents/` (tracked by
`.mono-managed.json`) for the third-party `@tintinweb/pi-subagents` dispatcher. Nothing reads
them now. `/mono-setup` removes the dispatcher from `settings.json`; run
`pi remove npm:@tintinweb/pi-subagents` to free the disk.

The first session start after the upgrade removes the old agent files one time. It reads the
manifest (`.mono-managed.json`, or the older `.rpiv-managed.json`) in `~/.pi/agent/agents/` and
in the project's `.pi/agents/`. It deletes each listed file whose content still has the
recorded hash, then deletes the manifest. An empty project `.pi/agents/` is removed too. A file
that you changed stays, and one notice names it; delete it when you no longer need it. Files
that the manifest does not list, such as your own agents, are never touched. A `models.json` key such as `agents.codebase-locator` no longer applies; session start
warns about it.
