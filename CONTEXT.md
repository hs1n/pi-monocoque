# pi-monocoque

pi-monocoque is an independent fork of `rpiv-mono`. It ships the `@hs1n/rpiv-*` family of Pi
extensions and some skills as a Pi source. Some words below have a narrower meaning here than in Pi or in the
upstream docs. When two meanings conflict, this file decides. The guidance in `docs/` and
`packages/<package>/docs/` has the details (read it from disk), and `FORK_NOTICE.md` has the
provenance. This file only sets the vocabulary.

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
A Pi extension package of this repo. The `pi.extensions` list in the root `package.json` is the
single source of truth. A sibling must load without the other siblings.
_Avoid_: plugin, module, addon, dependency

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
that makes side calls.
_Avoid_: sidecall, sub-call, secondary request, side conversation

### Skill ownership

This repo installs four skill sources, 11 skills in total:

- `skills/commit/`: one skill of this fork. It is a short rewrite of the upstream `commit` skill.
- `skills/matt-pocock/`: eight engineering skills of Matt Pocock. The repo has a copy, and the
  root `pi` manifest ships it. The fork edits two files of the set, `grilling/SKILL.md` and
  `triage/SKILL.md`.
- `skills/skill-master/`: a Pi-native fork of the `skill-creator` skill by Anthropic. The fork
  edits it and does not keep it verbatim.
- `skills/repo-5s/`: one skill of this fork. It cleans up a repository.

Pi resolves a skill by its name. A copy at a higher precedence hides the bundled body. The order
is `<cwd>/.agents/skills > <cwd>/.pi/skills > ~/.agents/skills > ~/.pi/agent/skills > installed
package (this fork)`. No check reports a hidden skill.
_Avoid_: two skills with the same name

**research** (the artifact path):
Research documents are at `.artifacts/research/<YYYY-MM-DD_HH-MM-SS>_<topic>.md`. Git
ignores them. Write a new research note there.
_Avoid_: a different folder for research notes

### Guidance

**guidance**:
Internal design notes for a person or an agent that changes the code. Today they are the
`architecture.md` files under `docs/` and `packages/<package>/docs/`. Nothing loads them into the
session: you read them from disk. Guidance is not an ADR, which records a decision. It is not user
reference, such as `configuration.md` in the same folder. It is also not the root `AGENTS.md`,
which Pi loads.
_Avoid_: architecture doc, CLAUDE.md, context file

**details**:
A `details.md` file beside some guidance files. Read it when you need the module map or the list of files.
_Avoid_: appendix, deep dive, reference

### Subagents

**profile** (subagent profile):
One of the three dispatch identities of the `Agent` tool. `scout` is read-only: it investigates and
verifies. `reviewer` is read-only: it reviews a diff, plan or claim and reports findings with
severity and evidence. Scouts and reviewers run in parallel. `worker` writes files, and workers
run one at a time. A profile fixes a child's tools and its system prompt. Nothing else names a
subagent.
_Avoid_: role, agent type, named agent, persona, `subagent_type` value other than the three

### Tickets

**ticket**:
One work item in one file: `.scratch/<feature-slug>/issues/<NN>-<slug>.md`. The numbers start at
`01`, in dependency order. A set of tickets can come from a **spec**.
`docs/agents/issue-tracker.md` sets the field names. If that file and the template in a skill do
not agree, the file is correct. A finished ticket has
`**Status:** done`.
_Avoid_: issue (that names a GitHub tracker item, and this repo has no tracker that stores one)

**spec**:
`.scratch/<feature-slug>/spec.md`: the problem statement that a set of tickets comes from.
_Avoid_: plan

**tracker**:
The location of the tickets. Here, that is local Markdown under `.scratch/`, as
`docs/agents/issue-tracker.md` records. It is not GitHub. Issues are disabled on this repo, and
a committed file stays in each clone.
_Avoid_: backlog, queue, GitHub issues

**.scratch/**:
The root for ticket artifacts. It is intentionally **not** in `.gitignore`, because a ticket
must stay after the session and go with each clone. **.artifacts/** is the opposite: Git
ignores it, and it stays local. Do not confuse the two roots. Artifacts are temporary,
and tickets are permanent.
_Avoid_: treating `.scratch/` as scratch space, adding it to `.gitignore`

### Conventions

**decision code**:
A plan or phase citation in parentheses, such as `(c2r3)`. Committed `.ts` files must not have
one. A comment states the contract in place.
_Avoid_: plan code, ticket id, reference

**thoughts/**:
The artifact root from the upstream era (`thoughts/shared/…`). The root is now
`.artifacts/`. Nothing writes `thoughts/` now. `.gitignore` and `biome.json` still accept it, for
trees from before the move.
_Avoid_: thoughts/shared, using it for new artifacts
