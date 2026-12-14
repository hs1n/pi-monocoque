# pi-monocoque

pi-monocoque is an independent fork of `rpiv-mono`. It ships the `@hs1n/rpiv-*` family of Pi
extensions as a Pi source. Some words below have a narrower meaning here than in Pi or in the
upstream docs. When two meanings conflict, this file decides. `.mono/guidance/**` has the
details (the orchestrator injects it), and `FORK_NOTICE.md` has the provenance. This file only sets
the vocabulary.

## Language

### Provenance

**upstream**:
`juicesharp/rpiv-mono`, stopped at v2.13.8 (`2d88b79c`). The maintainer removed the `upstream`
remote after the final sync. No merge path exists.
_Avoid_: origin, parent repo, source

**@juicesharp**:
The npm scope of upstream. It identifies the artifacts of upstream. This fork must not use it.
_Avoid_: the old scope, the original scope

### Packages

**sibling**:
A Pi extension package that is registered in `extensions/orchestrator/siblings.ts`. That registry
is the single source of truth. One entry controls `/mono-setup`, the missing-sibling warnings
and presence detection.
_Avoid_: plugin, module, addon, dependency

**legacy sibling**:
A replaced package name in `LEGACY_SIBLINGS`. `/mono-setup` removes it from the settings. At
this time, the legacy siblings are `pi-subagents`, `@tintinweb/pi-subagents` (with its
`@gotgenes` fork), `rpiv-workflow` and `rpiv-btw`.
_Avoid_: deprecated sibling, old name

**host-provided**:
A package that Pi ships and maps to its own copy at load time: `typebox`, the three
`@earendil-works/pi-*` packages and the legacy `@mariozechner/*` names. Always declare it in
`peerDependencies: "*"`, never in `dependencies`. An installed copy puts two live copies of one
module in one process.
_Avoid_: bundled, vendored, built-in

**lockstep**:
Each `packages/*/package.json` has the same `version` as the root `package.json`. You edit the
version only in the root. `sync-versions.js` writes it to all other manifests, and `--check`
verifies them. Nothing is published, so the version is a marker, not a release.
_Avoid_: semver, independently versioned

### Side calls

**side call**:
A single model call that an extension makes outside the main transcript. It has its own prompt
and no tools, and it writes nothing back. `rpiv-advisor` is the only surface
that makes side calls. `rpiv-advisor/advisor/sidecall.ts` selects how to make a side call
on each host version.
_Avoid_: sidecall, sub-call, secondary request, side conversation

### Skill ownership

This repo installs three skill sources:

- `skills/matt-pocock/`: the engineering skills of Matt Pocock. The repo has a copy, and the
  root `pi` manifest ships it. The fork edits one file of the set, `grilling/SKILL.md`.
- `skills/skill-master/`: a Pi-native fork of the `skill-creator` skill by Anthropic. The root
  manifest ships it. The fork edits it and does not keep it verbatim.
- `packages/rpiv-pi/skills/`.

Three names exist in both the matt-pocock set and the rpiv-pi set: `research`, `implement` and
`code-review`. **The vendored copies own all three**; the in-package bodies were deleted, so no
name is in both sets today. `docs/adr/0006-the-vendored-set-owns-the-colliding-names.md` records
why.

**research**, **implement**, **code-review**:
These names resolve to Matt Pocock's bodies. A copy at a higher precedence would hide them, and
`/skill:<name>` is the only path that dispatches a skill. The order is `<cwd>/.agents/skills >
<cwd>/.pi/skills > ~/.agents/skills > ~/.pi/agent/skills > installed package (this fork)`
(`scripts/fork-own-skill.mjs`). The vendored set has the **lowest** precedence, because it is
part of the installed package. So it is correct only while no copy of the same name sits above
it. `npm run check:skill-names` guards the repo, and at `session_start` the orchestrator warns when a
copy outside the package hides a bundled skill.
_Avoid_: re-adding one of the three to `packages/rpiv-pi/skills/`, excluding one of them from the vendored set again, treating the collision as a taste question

**The repo keeps its own artifact conventions, and the vendored bodies do not know them.** The
swap changed method, not layout:

- Research documents stay at `.mono/artifacts/research/<YYYY-MM-DD_HH-MM-SS>_<topic>.md`. The
  vendored `research` writes "where the repo already keeps such notes", so this path **is** the
  instruction. Every consumer (`blueprint`, `quick-plan`) still reads it.
- Plans stay at `.mono/artifacts/plans/`, produced by `blueprint` and
  `quick-plan`. The vendored `implement` reads a spec or tickets, not a plan file, and does not
  flip the plan's checkboxes; `validate` and `revise` still read those files, so whoever
  executes a plan updates the boxes.
- `.mono/artifacts/reviews/` is **legacy**: the vendored `code-review` reports in the
  conversation and writes no file.
_Avoid_: assuming a vendored stage writes the artifact its in-package predecessor wrote

**the rest of matt's set** (`grill-with-docs`, `to-spec`, `to-tickets`, `triage`,
`wayfinder`, `tdd`, `prototype`, `handoff`, `codebase-design`, `domain-modeling`,
`writing-for-agents`, `pr`, `retro`):
These are the skills of Matt Pocock. Nothing in this repo dispatches them by name. They are the
part of the flow that a person controls. You start them with `/skill:<name>`, or the agent
selects them. `research`, `implement` and `code-review` are Matt's too now, but they hold names
in the pipeline above, so they are listed there.
_Avoid_: assuming they are interchangeable with the pipeline stages above

### Guidance

**guidance**:
A `.mono/guidance/**/architecture.md` file. These files make a shadow tree that copies the
source layout. The orchestrator's guidance engine injects them into the session. A guidance file
is not the same as a root `AGENTS.md`. The resource loader of Pi injects the root `AGENTS.md`.
_Avoid_: architecture doc, CLAUDE.md, context file

**details**:
A `details.md` file beside a guidance file. The orchestrator does NOT inject it. Read it when you need
the module map or the list of files.
_Avoid_: appendix, deep dive, reference

**the ladder**:
At each directory depth, the first file that exists from `AGENTS.md > CLAUDE.md >
.mono/guidance/<sub>/architecture.md`. At depth 0, the ladder checks only the shadow tree,
because Pi already loads a root `AGENTS.md` or `CLAUDE.md`.
_Avoid_: precedence, resolution order

### Multi-stage work

**pipeline**:
The stage sequence that the developer controls (`discover → research → blueprint or quick-plan →
implement → validate`). You start each stage with `/skill:<name>`. A person sets the pace, and
no runner is used. For fan-out inside a skill, the agent uses the `Agent` tool of
`mono-subagent`. No declared graph controls it.
_Avoid_: workflow, flow, process

**profile** (subagent profile):
One of the two dispatch identities of the `Agent` tool. `scout` is read-only: it investigates,
verifies and reviews, and scouts run in parallel. `worker` writes files, and workers run one at
a time. A profile fixes a child's tools and its system prompt. Nothing else names a subagent.
_Avoid_: role, agent type, named agent, persona, `subagent_type` value other than the two

**brief**:
A named playbook file, for example `codebase-locator` or `diff-auditor`. It has YAML
frontmatter (`name`, `profile`, `description`) and a body. A skill calls `Agent({ brief: "<name>", … })`. The
`Agent` tool takes the profile from the brief and adds the body to the child's system prompt.
The 12 bundled briefs are in `packages/rpiv-pi/skills/_shared/briefs/`. A project can add or
replace a brief in `.mono/briefs/`. A brief sets the scope and the output format; it never adds
tools. The briefs were the named agents of the third-party dispatcher.
_Avoid_: agent, specialist (as a dispatch target)

### Tickets

**ticket**:
One work item in one file: `.scratch/<feature-slug>/issues/<NN>-<slug>.md`. The numbers start at
`01`, in dependency order. `to-tickets` writes the tickets. First, `to-spec` writes the **spec**
that the tickets come from. `docs/agents/issue-tracker.md` sets the field names. If that file
and the template in a skill do not agree, the file is correct. A finished ticket has
`**Status:** done`.
_Avoid_: issue (that names a GitHub tracker item, and this repo has no tracker that stores one)

**spec**:
`.scratch/<feature-slug>/spec.md`: the problem statement that a set of tickets comes from.
`to-spec` writes it from the conversation, not from an interview.
_Avoid_: plan (a plan is a `.mono/artifacts/plans/` artifact, a pipeline output, and uncommitted)

**tracker**:
The location of the tickets. Here, that is local Markdown under `.scratch/`, as
`docs/agents/issue-tracker.md` records. It is not GitHub. Issues are disabled on this repo, and
a committed file stays in each clone.
_Avoid_: backlog, queue, GitHub issues

**.scratch/**:
The root for ticket artifacts. It is intentionally **not** in `.gitignore`, because a ticket
must stay after the session and go with each clone. **.mono/artifacts/** is the opposite: Git
ignores it, and it stays local. Do not confuse the two roots. Pipeline artifacts are temporary,
and tickets are permanent.
_Avoid_: treating `.scratch/` as scratch space, adding it to `.gitignore`

### Conventions

**decision code**:
A plan or phase citation in parentheses, such as `(c2r3)`. Committed `.ts` files must not have
one. A comment states the contract in place.
_Avoid_: plan code, ticket id, reference

**ratchet**:
`scripts/file-size-baseline.json`, which applies to `packages/rpiv-pi`. A file in the baseline
can grow only by a small allowance in each regeneration cycle. A new file must fit a class
limit. Each increase shows as a diff of the baseline.
_Avoid_: budget, threshold, line cap

**thoughts/**:
The artifact root from the upstream era (`thoughts/shared/…`). Its contents moved to
`.mono/artifacts/`. Nothing writes it now. `.gitignore` and `biome.json` still accept it, for
trees from before the move.
_Avoid_: thoughts/shared, using it for new artifacts
