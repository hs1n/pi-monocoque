# mono-guard-rules

Library (not published) in `pi-monocoque`. Lockstep version with the rest of the family — never
bump independently. It is **not** a Pi extension: no `pi` field, no line in the root `pi` manifest,
no entry in `scripts/fork-pi-install.sh` `CORE`.

## Responsibility

The pure command and path checks shared by the guards that protect a Pi session from operations
that cannot be undone or that reach outside the project. The rules moved out of
`mono-subagent/worker-guard.ts` so that the worker child guard and the main-session guard in
`mono-bash-guard` block with the same rules, instead of drifting as two copies (ADR 0001: shared
family behaviour lives in library packages).

## Module map
```
index.ts     — barrel re-export
rules.ts     — resolveReal, isInside, findProjectRoot, the shell tokenizer/parser,
               checkCommand, checkPath, GuardVerdict
rules.test.ts — the predicate tests (allowed, git, rm, shells, xargs, find, paths, bypasses)
```

## Consumers
- **`@hs1n/mono-subagent`** — `worker-guard.ts` imports `checkCommand`, `checkPath`,
  `findProjectRoot`, `resolveReal`.
- **`@hs1n/mono-bash-guard`** — `index.ts` imports `checkCommand`, `checkPath`, `findProjectRoot`,
  `resolveReal`.

## Rules
- **A deny list.** A command that matches no rule runs. A command the guard cannot parse is
  blocked: the default for doubt is deny. `checkPath` denies a path outside `root` and a path
  inside `.git/`, with no temp exception. Only the shell write targets (`checkWriteTarget` through
  `isSafeWriteTarget`) allow the `/dev/…` stream names and the system temp folder. The two rules
  are deliberately separate: a temp folder is a supported scratch target for a redirect or `tee`,
  and `edit`/`write` stay inside the project. Do not widen `checkPath` to temp — `test/setup.ts`
  puts `HOME` under the system temp folder, so an `edit` or `write` anywhere in temp would make
  `~/.bashrc` and every fixture path writable.
- **No Pi import, no config, no state.** The module imports only Node built-ins. It does not know
  how a guard words its block reason or where a guard's config lives; each extension owns that.
  There is no module-level singleton and no `globalThis` cache, so `test/setup.ts` needs no reset.
- **Paths resolve through symlinks component by component**, so `link/../x` cannot collapse
  lexically out of the root. `findProjectRoot` walks up to the nearest `.git` folder, else `cwd`.
- **Changing a rule changes both guards.** Update `rules.test.ts` with the rule, and check whether
  either guard's docs or guideline text claims the old behaviour.
- **No dependencies.** Do not add one for a guard rule; Node built-ins only. A Pi type or a config
  helper belongs in the extension, not here.
