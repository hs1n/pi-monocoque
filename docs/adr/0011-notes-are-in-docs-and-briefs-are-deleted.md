# The notes are in `docs/`, and briefs are deleted

On 2026-12-16 the fork moved its internal notes out of `.mono/` and deleted the `brief` feature of
`mono-subagent`. This record reverses the part of
[ADR-0008](./0008-the-pipeline-advisor-and-args-are-deleted.md) that kept `brief` support.

## The principle

An extension of this repo does not require a fixed project directory in a downstream repo. Pi can
load an extension in any project, and that project has its own workflow. This principle applies only
to extensions. The vendored skills are out of scope.

## Reasons

- `mono-subagent` looked for briefs in `<root>/.mono/briefs/` of each project. Other repos do not
  know this path and do not use it. Thus the documentation described something that did not occur.
- No package offers briefs since the fork deleted `rpiv-pi`. Thus the event that let an extension
  add a brief directory also had no user.
- The other files in `.mono/` were design notes and local artifacts of this repo. They are not an
  interface for other projects.

## What moved

| Before | Now |
| --- | --- |
| `.mono/guidance/architecture.md` and `details.md` | `docs/` |
| `.mono/guidance/scripts/` and `test/` | `docs/scripts/` and `docs/test/` |
| `.mono/guidance/packages/<package>/` | `packages/<package>/docs/` |
| `.mono/artifacts/` | `.artifacts/` |

Guidance and `.artifacts/` concern only this repo. The table gives their current locations. It does
not give requirements: a package can have no notes, and no guard checks the files or their names.

## Consequences

- **BREAKING:** the `Agent` tool has no `brief` parameter, and `subagent_type` is required. The
  event that added brief directories, the project directory `.mono/briefs/` and the model config for
  one brief are gone.
- Pi still does not load the guidance. `AGENTS.md` tells the reader to read it.
- Git ignores `.artifacts/`. It also still ignores `.mono/artifacts/`, for trees from before the move.
- Older ADRs, tickets and changelog sections keep the old paths. They are history.
- Git keeps the code of the `brief` feature. The last commit that holds it is `e1bc26c6`.
