# Matt Pocock's skills, vendored

The engineering skills from [`mattpocock/skills`](https://github.com/mattpocock/skills), kept in
this repo so the setup is reproducible from a clone instead of depending on an unversioned
directory under `$HOME`. Shipped through the root `pi` manifest's `pi.skills`, so
`pi install git:github.com/hs1n/pi-monocoque` brings them back.

**License: MIT, © 2026 Matt Pocock** — see [`LICENSE`](./LICENSE), which travels with these copies
because the licence requires it. Nothing here is this fork's work, with four exceptions:
`grill-me`, `grilling`, `improve-codebase-architecture` and `triage` carry fork edits — see
[Fork-modified: four skills](#fork-modified-four-skills).

## What is and isn't here

This is a **curated subset**, not upstream's collection. Upstream groups its skills under
`engineering/`, `misc/`, `productivity/`, `in-progress/` and `deprecated/`; 8 are kept here:
`codebase-design`, `diagnosing-bugs`, `domain-modeling`, `grill-me`, `grilling`,
`improve-codebase-architecture`, `triage` and `writing-for-agents`.

The fork vendored 26 skills at v1.3.2 and later deleted 18 of them, because each skill adds a name
and text that a small model must read (`docs/adr/0009`). `PROVENANCE.json` keeps
the hash of each deleted copy in its `excluded` block.

Two more of upstream's skills were never vendored at v1.3.2:

| Not vendored | Why |
| --- | --- |
| `implement-spec` | Not in use here: it fans implementer subagents out over worktrees, which overlaps this fork's own `mono-subagent`. |
| `handoff` | Left out because the fork had its own handoff skills. The fork deleted those later (`docs/adr/0008`), so this repo has no handoff skill now. To add `handoff` is a new decision. |

A skill here declares no `contract:` block, and nothing in this repo reads one. Keep these copies
verbatim regardless — that is what makes drift detectable.

One upstream rename collides with this repo's own vocabulary, and the verbatim rule wins: upstream
v1.3.x renamed the domain document from `CONTEXT.md` to `GLOSSARY.md`, so `domain-modeling`
now speaks of `GLOSSARY.md` / `GLOSSARY-MAP.md`. **This repo still calls it `CONTEXT.md`** (`CONTEXT.md`, `docs/agents/domain.md`,
and the root `AGENTS.md` all use that name). The copies stay as upstream wrote them; the mapping
lives in `docs/agents/domain.md`, which is this repo's own file. Treat a proposal to rename
`CONTEXT.md` as a decision for this repo, not as a step to follow.

## Fork-modified: four skills

Four files in this set are not verbatim. `grilling/SKILL.md` carries an added paragraph that mirrors
the design tree into Pi's `todo` tool — each decision a task, prerequisites as `blockedBy`, the
frontier as the unblocked pending set.

`triage/SKILL.md` has one changed line. Upstream tells the user to run the skill
`setup-matt-pocock-skills` when the label mapping is missing. That skill is not here, so the line
says to read `docs/agents/triage-labels.md` and `docs/agents/issue-tracker.md`, or to ask the user.

`grill-me`, `improve-codebase-architecture` and `triage` tell the agent to "call the Skill tool"
with another skill's name. Pi has no Skill tool: it lists the skills and the agent reads one's
`SKILL.md`. Those lines now say to load the named skill by reading its `SKILL.md`; nothing else in
them changed.

These edits are **this fork's** changes, not Matt Pocock's, and they are MIT-covered like the rest.
Every other file here is unmodified. `FORK_NOTICE.md` records
the divergence and `PROVENANCE.json` carries the drift marker.

## Provenance

[`PROVENANCE.json`](./PROVENANCE.json) is the machine-derived record: for each of the 8, the
upstream `skillPath` and a `skillFolderHash` over the directory as it sits on disk. Those hashes
make drift detectable without re-downloading anything. Names the fork does not vendor, and why, are
in its `excluded` block — that block is the record a re-vendor reads before copying anything.

It is **pinned to a tag**: each unmodified copy matches upstream **v1.3.2**, tag `v1.3.2`, commit
`d1478fcb140db0b93c0c8df17bcfd311844749d0`, vendored on **2026-12-12**. Pin the tag, not `main`: the
branch moves, and a copy of a moving branch has no hash worth storing.

The first copy of this set came from an installer run on **2026-09-21** that recorded itself in
`~/.agents/.skill-lock.json`, and `PROVENANCE.json` used to be derived from that lock. **That path
is gone**: the lock is now present but empty (`skills: {}`), so it can no longer regenerate
anything, and the file records hashes this repo computes itself.

The `skillFolderHash` algorithm, so it can be reproduced:

```sh
# per skill directory, with the directory as the working directory
find . -type f | LC_ALL=C sort | while read -r f; do printf '%s\t%s\n' "${f#./}" "$(shasum -a 1 <"$f" | cut -d' ' -f1)"; done \
  | shasum -a 1 | cut -d' ' -f1
```

That is: sort the files by relative path, make one `<path>\t<sha1 of bytes>\n` line each, hash the
whole block. `PROVENANCE.json` names the same algorithm in `hashAlgorithm`. Entries under
`excluded` hash the upstream directory instead, so the skill not vendored is still fingerprinted.

## Updating — and the thing that will undo this

```sh
# 1. Get the release tag, not a branch.
curl -sSL https://codeload.github.com/mattpocock/skills/tar.gz/refs/tags/<tag> | tar xz -C /tmp/mpsrc
# 2. Copy every name PROVENANCE.json lists under `vendored`, verbatim.
#    Do not re-add a name listed under `excluded` without a decision.
# 3. Re-apply the fork edits in grilling/SKILL.md and triage/SKILL.md — a verbatim re-copy drops
#    them silently.
# 4. Make sure that no new name is also a skill name under skills/ (skill-master).
# 5. Regenerate PROVENANCE.json with the algorithm above; update upstreamVersion,
#    upstreamTag, upstreamCommit and vendoredAt.
```

Upstream's `deprecated/` and `in-progress/` buckets are not eligible as they stand: `deprecated/`
holds only a README, and everything in `in-progress/` is unfinished and unannounced. The `misc/`
bucket targets other harnesses or other repos (Claude Code hooks, Husky, a course scaffolder), so it
stays out too. Widening the set is a decision to take deliberately, because every added name is one
more candidate for the shadowing trap below.

**Do not re-run the installer that first put these in `~/.agents/skills`.** It is lock-driven, so it
can restore copies, deleted names included, into a location that outranks the installed package.
Those copies silently shadow the bundled ones. If the installer is wanted for something else, keep
its output out of `~/.agents/skills`.

## The precedence trap this arrangement accepts

Skill precedence is
`<cwd>/.pi/skills > <cwd>/.agents/skills > ~/.pi/agent/skills > ~/.agents/skills > installed package`.
The first copy of a name wins. The two project folders are read only in a trusted project.

These copies arrive at the **lowest** rank, as part of the installed package. They are
authoritative only while no higher-ranked copy of the same name exists — so `~/.agents/skills` must
stay empty of these 8 names. Keeping both does not merge them: it silently shadows the repo's
copies, and `/skill:<name>` runs the other one.

## Layout

8 skill directories, each with a `SKILL.md` plus whatever reference files it bundles:

- `*/agents/openai.yaml` — per-skill metadata, which upstream ships on every skill
- reference documents — `codebase-design/DESIGN-IT-TWICE.md`, `triage/AGENT-BRIEF.md`, …
- `diagnosing-bugs/scripts/hitl-loop.template.sh` — a script template, not an executable
