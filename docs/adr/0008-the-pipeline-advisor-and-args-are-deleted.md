# The pipeline, the advisor and the argument resolver are deleted

**Status: partly superseded by [ADR-0010](./0010-the-advisor-is-back-for-a-trial.md) and [ADR-0011](./0011-notes-are-in-docs-and-briefs-are-deleted.md).** ADR-0010 reverses the advisor part. ADR-0011 reverses the decision to keep `brief` support. The other parts stay.

The fork deleted three packages: `rpiv-pi` (the orchestrator extension, 17 pipeline skills and 12
briefs), `rpiv-advisor` and `rpiv-args`.

## Reasons

- The owner runs one small model. `/mono-models` gave each pipeline stage its own model. The
  advisor sent a step to a stronger reviewer model. With one model, neither has a use.
- The session logs show almost no use of the pipeline outside this repo.
- `rpiv-args` replaced placeholders in skill bodies. Only the skills of `rpiv-pi` needed it.

## What stays

- `skills/commit/`: a short rewrite of the `commit` skill. It uses plain Git commands and needs no
  other package.
- `mono-subagent`, with its `brief` support. No package in this repo offers briefs now. A project
  can still add them in `.mono/briefs/`.

This list is incomplete: `skills/skill-master/` and `skills/repo-5s/` also stayed, and
[ADR-0009](./0009-one-search-provider-english-only-eight-skills.md) later kept eight vendored skills
from `skills/matt-pocock/`.

## Consequences

- Nothing loads `.mono/guidance/` into a session. `AGENTS.md` tells the reader to read it.
- `/mono-setup` and `/mono-models` are gone. You edit `~/.config/mono-pi/models.json` by hand.
- The guards that served only `rpiv-pi` are gone: file sizes, skill-name collisions and slice
  overlap. The tests of `rpiv-pi` are gone too. One of them checked the root `pi` manifest against
  the packages, so now a person must check that.
- This repo has no handoff, validate or planning skill of its own.
- To get a package back, use `git revert` on its deletion.
