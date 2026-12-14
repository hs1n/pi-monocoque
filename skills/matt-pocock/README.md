# Matt Pocock's skills, vendored

The engineering skills from [`mattpocock/skills`](https://github.com/mattpocock/skills), kept in
this repo so the setup is reproducible from a clone instead of depending on an unversioned
directory under `$HOME`. Shipped through the root `pi` manifest's `pi.skills`, so
`pi install git:github.com/hs1n/pi-monocoque` brings them back.

**License: MIT, © 2026 Matt Pocock** — see [`LICENSE`](./LICENSE), which travels with these copies
because the licence requires it. Nothing here is this fork's work, with one exception:
`grilling/SKILL.md` carries a fork-added paragraph — see
[Fork-modified: `grilling`](#fork-modified-grilling).

## What is and isn't here

This is a **curated subset**, not upstream's collection. Upstream groups its skills under
`engineering/`, `misc/`, `productivity/`, `in-progress/` and `deprecated/`; these 26 were selected
from across them.

One of the 26 is no longer upstream's: `resolving-merge-conflicts` was removed from the plugin in
upstream v1.3.0, which archived it as a docs page (`docs/engineering/resolving-merge-conflicts.md`)
and put nothing in its place. This copy is kept on purpose, because the fork still uses the skill
and `ask-matt/SKILL.md` still routes to it. It is no longer compared against upstream — its hash in
`PROVENANCE.json` covers the local copy only, and a future update must leave it alone rather than
look for a source to copy.

Two of upstream's skills are deliberately **absent**:

| Not vendored | Why |
| --- | --- |
| `implement-spec` | Not in use here: it fans implementer subagents out over worktrees, which overlaps this fork's `blueprint` planner and its own `mono-subagent`. |
| `handoff` | Duplicates `packages/rpiv-pi/skills/create-handoff` and `resume-handoff`. Upstream's body writes the document to the OS temp directory; the fork's pair writes it into the repo. Two handoff commands with different destinations is one too many. |

`research`, `implement` and `code-review` are vendored, and they own those names in this repo: the
in-package bodies under `packages/rpiv-pi/skills/` were deleted, so the pipeline's three stages run
upstream's method. `docs/adr/0006-the-vendored-set-owns-the-colliding-names.md` records what that
cost and what deliberately did not change — the repo's own artifact paths (`.mono/artifacts/research/`,
`.mono/artifacts/plans/`) stayed, and `.mono/artifacts/reviews/` is now legacy because upstream's
`code-review` writes no file.

Two harness assumptions in those bodies do not hold here, and the copies keep upstream's wording
anyway:

- `research` says to spin up a **background** agent. This fork's `Agent` tool has no background
  mode; it returns when the child finishes, so the research child runs in the foreground.
- `implement` says to "call the Skill tool". Pi has no `Skill` tool; a skill is reached through
  `/skill:<name>`. Read those lines as "run the skill".

`pr` and `retro` were added at v1.3.2 because `ask-matt`, the router, now sends work to both: it
closes a build with `/pr` (the PR body) and `/retro` (what would have prevented the bug). With
them absent, two of its routes pointed at nothing.

A skill here declares no `contract:` block, and nothing in this repo reads one. Keep these copies
verbatim regardless — that is what makes drift detectable.

One upstream rename collides with this repo's own vocabulary, and the verbatim rule wins: upstream
v1.3.x renamed the domain document from `CONTEXT.md` to `GLOSSARY.md`, so `domain-modeling` and
`setup-matt-pocock-skills` now speak of `GLOSSARY.md` / `GLOSSARY-MAP.md` and offer to `git mv` a
legacy `CONTEXT.md`. **This repo still calls it `CONTEXT.md`** (`CONTEXT.md`, `docs/agents/domain.md`,
and the root `AGENTS.md` all use that name). The copies stay as upstream wrote them; the mapping
lives in `docs/agents/domain.md`, which is this repo's own file. Treat a proposal to rename
`CONTEXT.md` as a decision for this repo, not as a step to follow.

## Fork-modified: `grilling`

One file in this set is not verbatim. `grilling/SKILL.md` carries an added paragraph that mirrors
the design tree into Pi's `todo` tool — each decision a task, prerequisites as `blockedBy`, the
frontier as the unblocked pending set. That paragraph is **this fork's** change, not Matt Pocock's,
and it is MIT-covered like the rest. Every other file here is unmodified. `FORK_NOTICE.md` records
the divergence and `PROVENANCE.json` carries the drift marker.

## Provenance

[`PROVENANCE.json`](./PROVENANCE.json) is the machine-derived record: for each of the 26, the
upstream `skillPath` and a `skillFolderHash` over the directory as it sits on disk. Those hashes
make drift detectable without re-downloading anything. Names the fork does not vendor, and why, are
in its `excluded` block — that block is the record a re-vendor reads before copying anything.

It is **pinned to a tag**: the set now matches upstream **v1.3.2**, tag `v1.3.2`, commit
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
#    Leave resolving-merge-conflicts alone: upstream has no copy of it any more.
#    Do not re-add handoff: it is listed under `excluded`, because the fork's own
#    create-handoff/resume-handoff pair owns that job.
# 3. Re-apply the fork paragraph in grilling/SKILL.md — a verbatim re-copy drops it silently.
# 4. Re-check the exclusions: npm run check:skill-names must still pass.
# 5. Regenerate PROVENANCE.json with the algorithm above; update upstreamVersion,
#    upstreamTag, upstreamCommit and vendoredAt.
```

Upstream's `deprecated/` and `in-progress/` buckets are not eligible as they stand: `deprecated/`
holds only a README, and everything in `in-progress/` is unfinished and unannounced. The `misc/`
bucket targets other harnesses or other repos (Claude Code hooks, Husky, a course scaffolder), so it
stays out too. Widening the set is a decision to take deliberately, because every added name is one
more candidate for the shadowing trap below.

**Do not re-run the installer that first put these in `~/.agents/skills`.** It is lock-driven: at
the time it wrote a lock holding **25** names against the 22 then on disk, because it still listed
`code-review`, `implement` and `research`, which had been deleted from disk precisely because they
collide. That lock has since been emptied, so a re-run may restore the three into a location that
outranks the installed package — silently shadowing the rpiv skills they collide with. **That is the
exact failure this directory exists to prevent**, and it is why the absence of those three is
load-bearing rather than tidy. If the installer is wanted for something else, keep its output out
of `~/.agents/skills`, or verify afterwards that the three names are still absent.

## The precedence trap this arrangement accepts

Skill precedence is
`<cwd>/.agents/skills > <cwd>/.pi/skills > ~/.agents/skills > ~/.pi/agent/skills > installed package`.

These copies arrive at the **lowest** rank, as part of the installed package. They are
authoritative only while no higher-ranked copy of the same name exists — so `~/.agents/skills` must
stay empty of these 26 names. Keeping both does not merge them: it silently shadows the repo's
copies, and `/skill:<name>` runs the other one.

## Layout

26 skill directories, each with a `SKILL.md` plus whatever reference files it bundles:

- `*/agents/openai.yaml` — per-skill metadata, which upstream ships on every skill
- reference documents — `codebase-design/DESIGN-IT-TWICE.md`, `tdd/tests.md`, `teach/*-FORMAT.md`, …
- `setup-matt-pocock-skills/*.md` — the issue-tracker, domain and triage templates that skill writes
- `diagnosing-bugs/scripts/hitl-loop.template.sh` — a script template, not an executable
