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
A package that Pi ships and maps to its own copy at load time: `typebox`, the four
`@earendil-works/pi-*` packages and the legacy `@mariozechner/*` names. Always declare it in
`peerDependencies` (`typebox` as `"*"`, the `@earendil-works/pi-*` packages as `">=1.8.0"`, the
minimum Pi host), never in `dependencies`. An installed copy puts two live copies of one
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
and no tools, and appends nothing to the transcript. `rpiv-advisor`, `mono-goal` and
`mono-autoname` make side calls; they
resolve the host runtime facade through the shared `@hs1n/mono-sidecall` library, because siblings
never import each other (ADR-0001 update note).
_Avoid_: sidecall, sub-call, secondary request, side conversation

### Skill ownership

This repo installs two skill sources, 9 skills in total:

- `skills/matt-pocock/`: eight engineering skills of Matt Pocock. The repo has a copy, and the
  root `pi` manifest ships it. The fork edits four files of the set: `grill-me/SKILL.md`,
  `grilling/SKILL.md`, `improve-codebase-architecture/SKILL.md` and `triage/SKILL.md`. The other
  four stay verbatim (`FORK_NOTICE.md`).
- `skills/skill-master/`: a Pi-native fork of the `skill-creator` skill by Anthropic. The fork
  edits it and does not keep it verbatim.

Pi resolves a skill by its name. A copy at a higher precedence hides the bundled body. The order
is `<cwd>/.pi/skills > <cwd>/.agents/skills > ~/.pi/agent/skills > ~/.agents/skills > installed
package (this fork)`; the project folders are read only in a trusted project. No check reports a hidden skill.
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
_Avoid_: role (a desk **role** names a session), agent type, named agent, persona, `subagent_type` value other than the three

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

### Desk

The desk vocabulary is about **decisions** that wait for the user, not the decisions an ADR
records.

**desk**:
The one local place shared by every Pi session on the machine where decisions wait for the user
and workstreams are tracked. The user sees it with `/desk` and in the footer.
_Avoid_: board, inbox, backlog, queue

**decision**:
A question on the desk that waits for the user, open until it is answered or withdrawn.
_Avoid_: ticket, task, question

**answer**:
What the user says about a decision. It is the user's when given with `/desk`; an agent may record
it only from what the user said in its own session, and the desk marks it as recorded by an agent.
_Avoid_: reply, response, resolution

**asker**:
The writer that raised a decision on the desk, named by its **source**: a Pi session (an asking
session) or another writer, such as a remote agent. It is not necessarily the person who wants
the answer.
_Avoid_: requester, user

**source**:
The tag on a decision naming its **asker**. Only a Pi session's tag routes an answer back to a
session; other tags only identify the writer.
_Avoid_: requester, origin

**requester**:
The person in whose name a decision was raised, when that person is not the user. For a remote
agent's decision it can be a person other than the **asker**.
_Avoid_: asker, owner

**resolved** (decision):
A decision that is no longer open: decided or withdrawn. Who answered or withdrew it is kept.
_Avoid_: closed, done

**withdraw**:
To resolve a decision without an answer, so it no longer waits for the user. The desk records
whether the user or an agent withdrew it.
_Avoid_: close, cancel, delete

**workstream**:
A named piece of ongoing work tracked on the desk with an owner, a status (`active`, `waiting`,
`blocked`, `done`), a next step, and what it waits on. A decision names a workstream only as a
loose label, which need not exist yet.
_Avoid_: project, ticket, task

**orphaned decision**:
An open decision whose asking Pi session no longer runs. An answer reaches that session when the
user resumes it within the 30-day retention. The new session that `/new` starts has a new id, so
it never gets the answer.
_Avoid_: stale decision, abandoned decision

**delivered** (decision):
A resolved decision whose asking session got the news, by a follow-up or because its own agent
wrote the answer or withdrew it. A session that starts again gets the undelivered ones once.
_Avoid_: notified, sent

**role** (desk role):
The short name a Pi session shows on the desk, in its terminal title, and in other sessions'
footers. Two live sessions never share one: the second gets a suffix (`api-2`). It names a
session, not a subagent **profile**.
_Avoid_: session name, profile

**presence** (desk session):
What a running Pi session reports on the desk: its role, and new (no turn yet), working, idle or
waiting (a question dialog is open). An idle or waiting session waits for the user. The desk keeps presence only, not
session history.
_Avoid_: session history, agent status

**watcher**:
The per-session poll that notices when a decision the foreground session raised is resolved and
starts its next turn.
_Avoid_: listener, subscriber

**wrap**:
The user's request that every running session record where its work stands.
_Avoid_: checkpoint, snapshot

**footer** (desk footer):
The line in each Pi session's footer that shows the open decisions, who asked, and the other
sessions that wait for the user.
_Avoid_: status line, badge

### Goals

The goal vocabulary is about `mono-goal`. ADR-0018 sets its boundary.

**goal**:
What `/goal` sets: a title and a list of **criteria** that `mono-goal` checks after each settled
run. It is stored in `mono-desk-store` and names one **workstream**. Its status is `active`,
`blocked`, `achieved` or `cleared`. An older version also wrote `exhausted`. Nothing writes it
now. The store still reads it as an open status. `mono-goal` does not load or resume such a goal.
`/goal off` clears it, and `prune` deletes it.
_Avoid_: task, plan, objective

**criterion**:
One checkable condition of a goal, with an id (`c1`, `c2`, …). A `command` criterion passes when
its command exits with code 0. A `judgment` criterion gets its verdict from the judge.
_Avoid_: step, check, requirement

**verdict** (goal):
The result for one criterion at one check: `pass`, `fail` or `unknown`. `unknown` is not a pass.
_Avoid_: score, status

**owner session**:
The one Pi session that runs the checks and continuations of a goal. It is stored on the goal,
not taken from the workstream's `owner` or `source`.
_Avoid_: owner (that is the workstream field), asker

### Loops and automatic turns

The loop vocabulary is about `mono-loop`. ADR-0020 sets its boundary.

**loop**:
What `/loop` starts: one user prompt that `mono-loop` sends again and again as new turns of one
session. It waits, sends and counts, and it stops at its turn, time, failure and spend limits.
A loop judges nothing: it does not check if the work is done, and it has no criteria. A **goal**
judges its criteria and stops when they pass. When both run, `mono-goal` checks the loop runs as
it checks other runs. The state is in memory, for one session only.
_Avoid_: schedule, cron, job, workflow, goal

**loop turn**:
One turn that a **loop** sends: a header line (`Loop turn 3 of at most 20. …`) and the user's
prompt. Its run is a loop run. Only loop runs count toward the turn and failure limits. The spend
limit counts all session spend after `/loop`. Only the settle of a loop run starts the next timer.
_Avoid_: iteration, tick, step

**self-paced** (loop):
A **loop** with no interval. The model picks the delay before the next **loop turn**, or stops
the loop, with the `loop_next` tool. The model cannot change the prompt or the limits.
_Avoid_: adaptive, dynamic, auto

**automatic turn**:
A turn that a **sibling** starts with no prompt from the user. Examples are a loop turn, a goal
continuation, a desk answer, a todo nudge and a bash-guard resume. ADR-0025 gives all of them to
one scheduler in `mono-turn-kit`. A sibling that has not moved to it still sends its own turns.
_Avoid_: background turn, follow-up (a Pi delivery mode), autonomous turn

### Work tracking

Four ideas track work. They differ in owner and lifetime, so keep them apart.

| Idea | Owner | Lifetime | Where it is stored | Who changes it |
| --- | --- | --- | --- | --- |
| **todo** (`rpiv-todo`) | one Pi session | the session branch | entries in the session file; no other file | the model with `todo`; the user answers a task decision with `/todos triage` |
| **goal** (`mono-goal`) | its **owner session** | until achieved or cleared, then 30 days | `goals` in the desk database | the user with `/goal`; `mono-goal` in the owner session after each check |
| **workstream** (desk) | the desk, shared by all sessions | until done, then 30 days | `workstreams` in the desk database | agents with `desk`; the user with `/desk`; `mono-goal` for the workstream of its goal |
| **ticket** (`.scratch/`) | the repo | permanent, in Git | `.scratch/<feature-slug>/issues/` | anyone who commits; a finished ticket has `**Status:** done` |

The desk database is `$XDG_DATA_HOME/mono-desk/desk.db`, else `~/.local/share/mono-desk/desk.db`.
A `prune` at session start deletes closed rows after `RETENTION_DAYS` (30).

**todo**:
One task in the `todo` list of one Pi session, with a status and optional `blockedBy` links. It
has no file of its own. The session branch replays it. A task can hold a **decision** of its own,
which is task data, not a desk **decision**.
_Avoid_: ticket, workstream, goal

### Memory

**memory** (entry):
One short-lived piece of working knowledge that `mono-memory` saves in `mono-memory-store`. It
has a kind, text, tags and an optional workstream label. Every Pi session and local agent on the
machine shares it. An entry expires after its time to live, 48 hours by default and at most 7
days. An agent can forget only its own entries; the user can delete any entry with `/memory`.
_Avoid_: note, cache, knowledge base, desk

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
