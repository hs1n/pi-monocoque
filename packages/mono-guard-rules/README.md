# @hs1n/mono-guard-rules

Shared command and path guard rules. This package is internal to `pi-monocoque`: it is not a Pi
extension and it is never installed by itself.

## What it provides

- `checkCommand(command, root, cwd)` — whether a `bash` command may run. A deny list: a command
  that matches no rule runs, and a command the guard cannot parse is denied.
- `checkPath(path, root, cwd)` — whether an `edit` or `write` path stays inside the project root
  and outside `.git/`. Unlike a redirect or `tee`, it has no temp exception.
- `findProjectRoot(cwd)`, `resolveReal(base, path)`, `isInside(root, path)` — the project-root
  lookup and symlink-aware path resolution the checks use.
- `GuardVerdict` — `{ ok: true } | { ok: false; reason: string }`.

## Used by

- [`mono-subagent`](../mono-subagent) — the `worker` child guard (`worker-guard.ts`).
- [`mono-bash-guard`](../mono-bash-guard) — the main-session guard.

## Conventions

- No `pi` field and no root `pi` manifest entry: this is a library, not a sibling.
- No dependencies, no module state, no side effects.
- Rules are a deny list. Changing a rule changes both guards; the tests in `rules.test.ts` cover
  the predicate, not the guards.
