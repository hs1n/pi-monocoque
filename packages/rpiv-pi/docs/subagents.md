# Subagents: the rpiv-pi briefs

Skills send work to subagents through the `Agent` tool of
[`@hs1n/mono-subagent`](../../mono-subagent/README.md). `/mono-setup` installs it. The
[mono-subagent README](../../mono-subagent/README.md) owns the `Agent` tool. Read it for the
`scout` and `worker` profiles, the brief file format and project briefs in `.mono/briefs/`. Read
it also for the model order, the overview widget, the transcripts and the worker safety. This
page tells only what rpiv-pi adds. It lists the 12 briefs and the skills that dispatch them. It
also tells how to upgrade from the named agents.

```
Agent({ brief: "diff-auditor", description: "audit the patch", prompt: "<task>" })
```

## The bundled briefs

The 12 briefs are in `skills/_shared/briefs/`. rpiv-core offers this directory to the `Agent`
tool on the Pi event bus (`brief-dirs.ts`). It does not import `mono-subagent`. For the file
format, see [Briefs](../../mono-subagent/README.md#briefs). You can add or replace a brief in a
project. See [Where the tool finds briefs](../../mono-subagent/README.md#where-the-tool-finds-briefs)
and [Limits on a project brief](../../mono-subagent/README.md#limits-on-a-project-brief).

All 12 briefs run as `scout`. Each skill that dispatches lists its briefs on one line in its
**Subagent dispatch** section. The **Used by** column below gives the same lists by brief.

## Briefs that investigate

| Brief | Purpose | Used by |
| --- | --- | --- |
| `codebase-locator` | Finds *where* code is (files, directories, components) and ranks the most important rows. A "super grep/find/ls". | `annotate-guidance`, `architecture-review`, `discover`, `frontend-design`, `revise` |
| `codebase-analyzer` | Follows one component from end to end and reports its implementation details. | `annotate-guidance`, `architecture-review`, `blueprint`, `design`, `discover`, `explore`, `pr-triage`, `revise` |
| `codebase-pattern-finder` | Finds similar implementations and usage examples, with code snippets to use as models. | `annotate-guidance`, `blueprint`, `design`, `quick-plan`, `revise` |
| `integration-scanner` | The reverse-reference partner of `codebase-locator`: inbound references, outbound dependencies, config registrations, event subscriptions. | `blueprint`, `design` |
| `precedent-locator` | Finds similar past changes in git history: commits, blast radius, follow-up repairs, lessons. | `blueprint`, `design` |
| `artifacts-locator` | Finds previous research, designs, plans and reviews in `.mono/artifacts/`. | `revise` |
| `artifacts-analyzer` | Examines one research topic in detail across `.mono/artifacts/`. | `revise` |
| `web-search-researcher` | Researches what is only on the web. Needs [`@hs1n/rpiv-web-tools`](../../rpiv-web-tools/README.md) for `web_search` / `web_fetch`. | `blueprint`, `design`, `explore` |

## Briefs that verify

| Brief | Purpose | Used by |
| --- | --- | --- |
| `diff-auditor` | Row-only patch auditor: `file:line \| verbatim \| surface-id \| note`, no narrative, no severity. | `pr-triage` |
| `slice-verifier` | Examines a new slice before it is locked: forward references, cross-slice symbol mismatches, decision drift, atomicity. | `blueprint`, `design` |
| `artifact-code-reviewer` | Reviews each code fence of a finalized artifact for quality, codebase fit and actionability; one severity-tagged row per finding. | `blueprint`, `plan` |
| `artifact-coverage-reviewer` | Checks that each Verification Note and Precedent entry lands in a success criterion or in code. | `blueprint`, `plan` |

No brief uses `worker` today. The vendored `implement` runs in the main session and dispatches
no brief. Use `worker` when an orchestrator gives a planned change, or a list of findings to fix,
to a child.

## Models

An `agents` key in `models.json` is a profile (`scout`, `worker`) or a brief name, such as
`agents.diff-auditor`. Set it with `/mono-models set agents <scout|worker|brief> …`. Remove it
with `/mono-models unset agents <name>`. For the order in which the keys apply, see
[Models](../../mono-subagent/README.md#models). For the file and the commands, see
[models-config.md](./models-config.md).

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
