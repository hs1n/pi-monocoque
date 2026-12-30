# scripts/ (repo guards and versioning)

## Responsibility
Repo guards for the pi-monocoque workspace, plus the lockstep version writer. **There is no
release pipeline and no npm publish path** — this fork installs into Pi as a Pi source, or
from a local checkout, never as a registry package. `sync-versions.js` writes the lockstep
invariant: the root `package.json` `version` is the truth, and every `packages/*` version
plus every intra-monorepo `dependencies`/`devDependencies` range (`^<version>`) is derived
from it — the only script that writes files (`--check` is its read-only twin).

The `check-*.mjs` scripts are **guards**: each one reads, reports, and exits. What each guard refuses,
why, and the mechanics behind the refusal are in **`details.md`** beside this file — read it
before changing a guard's behaviour, not to learn its name.

## Dependencies
Node built-ins only. No guard starts a child process. Reads the **root** `package.json` as the canonical version oracle. Zero third-party packages. One exception: `smoke-load.mjs` is a probe, not a guard, and imports `jiti`, which comes through `@earendil-works/pi-coding-agent`.

## Consumers
- **Developers**: bump the root `package.json` `version`, then `npm run versions:sync`
- **CI** (`.github/workflows/ci.yml`): `check:decision-codes` + `versions:check` + `check` + `smoke:load` + `smoke:subagent` + `coverage` on push/PR (Node 22/24)
- **CI job `latest-pi`** (Node 22): installs the latest Pi host packages with `--no-save`, then runs `tsc --noEmit`, `npm test` and both smokes. It has `continue-on-error: true`, so host drift is visible but does not block a merge. Details: `details.md` § Load Probe and Latest-Pi Job
- **Husky hooks**: `pre-commit` runs `check:decision-codes` → `check`; `pre-push` runs `coverage`

## Commands

| Command | Script | Exit contract |
|---|---|---|
| `npm run check:decision-codes` | `check-no-decision-codes.mjs` | 0 clean; 1 per parenthesized citation in scoped `.ts`, or a `GUARDED_DIRS` target that is missing or holds no `.ts` |
| `npm run check:host-provided-deps` | `check-host-provided-deps.mjs` | 0 clean; 1 per manifest field / unaliased import specifier |
| `npm run check:unused-deps` | `check-unused-deps.mjs` | 0 clean; 1 per declaration no source imports |
| `npm run check:manifest` | `check-manifest.mjs` | 0 clean; 1 per root `pi.extensions` entry that is missing, extra, duplicate or absent on disk, and per `CORE` name in `fork-pi-install.sh` that is missing or extra |
| `npm run smoke:load` | `smoke-load.mjs` (imports `jiti`) | 0 each root extension entry loads and default-exports a function; 1 otherwise. No key, no network, no Pi start |
| `npm run smoke:subagent` | `packages/mono-subagent/smoke/run.mjs` | 0 each scenario passes in `pi -p` with a faux model; 1 otherwise. No key, no network |
| `npm run smoke:loop` | `packages/mono-loop/smoke/run.mjs` | 0 each `/loop` scenario passes in `pi --mode rpc` with a faux model; 1 otherwise. No key, no network. About 90 s, not in CI |
| `npm run versions:sync` / `versions:check` | `sync-versions.js` | sync writes and exits 0; `--check` exits 1 listing every mismatch |
| `npm run eval:goal-judge` | `packages/mono-goal/eval/run.ts` (through `jiti`) | 0 no false pass; 1 false passes above the threshold (0); 2 a judge call failed or no judge model is usable. Calls a paid model: not in CI, `npm test` or a hook. `--dry-run` calls no model and exits 0 |
| `npm run check` | — | chains host-provided-deps → unused-deps → manifest → Biome `--write` → `tsc --noEmit` |
| `node scripts/fork-license-audit.mjs .` | fork-only tooling | see `FORK_NOTICE.md` § Third-party licenses |
| `bash scripts/fork-pi-install.sh` | fork-only tooling | see `INSTALL-FORK.md` |

## Module Structure
```
sync-versions.js       — Lockstep writer: root version → every package version + intra-monorepo dep range (idempotent; `--check` verifies without writing)
check-no-decision-codes.mjs — Pre-commit guard: no parenthesized decision-code citations in scoped *.ts; a missing or empty guarded dir fails
check-host-provided-deps.mjs — Pre-commit guard: no host-provided package in `dependencies`/`optionalDependencies`; host-provided peers must be `>=1.8.0` (`@earendil-works/pi-*`) or `"*"` (`typebox`); no unaliased `typebox` import specifier
check-unused-deps.mjs — Pre-commit guard: every `dependencies`/`peerDependencies`/`optionalDependencies` entry is imported by the declaring package (host-provided exempt)
check-manifest.mjs — Pre-commit guard: the root `pi.extensions` list and the `CORE` list in fork-pi-install.sh name each extension package, and nothing else
smoke-load.mjs — Load probe: jiti-imports each root extension entry and checks for a default-exported function
fork-license-audit.mjs — Fork-only: dependency license inventory + copyleft/unknown flagging
fork-pi-install.sh     — Fork-only: install this checkout's packages into Pi by local path
```

## Architectural Boundaries
- **NO third-party deps** — Node built-ins only; semver matching is a regex, not a dependency
- **The root `package.json` is the canonical version oracle** — every package follows it, and nothing reads a version from a package manifest
- **A `"*"` peer is intentionally untouched** by `sync-versions.js` (a workspace peer with any other range follows the version) — the zero-cross-imports contract requires `"*"`; rewriting one would smuggle a range into a field that means "whatever the host or sibling provides"
- **Fail-fast via `process.exit(1)`** — no thrown errors at top level
- **Lockstep is sacred** — exactly one source of truth (the root `version`); `sync-versions.js` derives the other manifests, `--check` proves it
- **A root version that is not semver fails before a package is read** — it is the only number left to get wrong
- **Filesystem-driven discovery** — `readdirSync("packages")` is the only enumeration mechanism; a new package is covered on arrival
- **`private: true` packages bump but are not installed by the root manifest** — `@hs1n/rpiv-test-utils` is workspace-only
- **No publish path** — no `npm publish`, no release script, no CHANGELOG promotion; the repo ships as a Pi source and nothing else
- **Host-provided packages are never `dependencies`** — Pi supplies and aliases them; an installed copy is a second live instance in one process
- **Only host-aliased import specifiers** — `typebox`, `typebox/compile`, `typebox/value` (and the `@sinclair/typebox` spellings) resolve to the host's copy; any other subpath is a second instance or a load-time failure

<important if="you are bumping versions or adding a package">
## Versioning (no publish path)
1. **One version, in the root.** Bump `version` in the root `package.json`, then `npm run versions:sync` — it writes every `packages/*` version and rewrites intra-monorepo deps to `^<version>`. `npm run versions:check` is the read-only form CI runs. Never hand-edit a package version. Nothing consumes the number — there is no registry to publish to.
2. **Do not add `npm publish` / `prepublishOnly` / release scripts back.** This checkout is installed into Pi as a Pi source or from a local path; the monorepo root's `pi` manifest is what makes the root a valid package root.
3. **Bumping the `@earendil-works/pi-*` devDependencies is a real change**: bump the exact pins in root `devDependencies` (and mirror them in root `overrides`), then `npm install`, `npm run check`, `npx vitest run`, and a real load against that host version (`pi --no-session -nt -p OK` with the packages installed) before committing. Why they are pinned exact: `details.md` § Fresh-Resolution Hazard.
4. Adding a package: create `packages/<name>/package.json` (any placeholder version), run `npm run versions:sync` to stamp the root version onto it, and — if it is a Pi extension — add it to the root `pi.extensions` manifest so a git/root install picks it up. Full checklist: `docs/details.md`.
5. **CHANGELOGs are historical.** Nothing promotes them; add entries under `[Unreleased]` by hand when a change is worth recording.
</important>
