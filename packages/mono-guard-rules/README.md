# @hs1n/mono-guard-rules

Shared command and path guard rules. This package is internal to `pi-monocoque`: it is not a Pi
extension and it is never installed by itself.

## What it provides

- `checkToolCall(toolName, input, cwd)` — the one entry point. It resolves the project root
  from `cwd` (nearest folder with `.git`, else `cwd`), then checks a `bash` command or an
  `edit` / `write` path. Another tool name is allowed. A `cwd` without `.git` that is HOME or a
  folder above it is no project: each path check then denies.
- `GuardVerdict` — `{ ok: true } | { ok: false; reason: string }`.
- `matchesOption(arg, option)` — exact option or `option=value`, GNU long-option prefix
  (`--out` for `--output`) and short-option cluster (`-no`, `-ofile` for `-o`) matching, shared
  by the deny-list rules and the read-only allowlist in `mono-subagent/bash-guard.ts`.
- `FIND_BLOCKED_OPTIONS` — the ordered list of `find` options both guards block (`-delete`,
  `-exec`, `-execdir`, `-ok`, `-okdir`, `-fprint`, `-fprint0`, `-fprintf`, `-fls`). The deny-list
  `find` checks and the read-only allowlist both use it.

The rules are a deny list: a command that matches no rule runs, and a command or path the guard
cannot read is denied. An `edit` / `write` path must stay inside the project root and outside
`.git/`.

## Used by

- [`mono-subagent`](../mono-subagent) — the `worker` child guard (`worker-guard.ts`) and the
  `scout` / `reviewer` read-only bash guard (`bash-guard.ts`, which shares `matchesOption` and
  `FIND_BLOCKED_OPTIONS`).
- [`mono-bash-guard`](../mono-bash-guard) — the main-session guard.

## Conventions

- No `pi` field and no root `pi` manifest entry: this is a library, not a sibling.
- No dependencies, no module state, no side effects.
- Rules are a deny list. Changing a rule changes both guards; the tests in `rules.test.ts` cover
  the predicate, not the guards.
