# scripts/ — guard mechanics and history

Per-guard reasoning split out of `architecture.md`, which carries only the rules and the
command table. Read this when you are changing a guard's behaviour, arguing about a
violation, or wondering why a pin exists.

## Fresh-Resolution Hazard (why root devDependencies are pinned EXACT)
The old release path deleted `package-lock.json` + `node_modules` and reinstalled ("lockfile
honesty"), so on release day caret specs re-resolved to whatever npm served — that broke
the v2.0.0 release twice: biome `^2.5.0` → 2.5.5 (new lint errors failed pre-commit) and pi
`^0.80.5` → 0.80.10 (`modelRegistry` → `modelRuntime` rename broke tsc). That path is gone,
but the pins stay: the root `devDependencies` are pinned **exact** (biome, tsc, vitest,
coverage, pi-*, typebox, husky) so a fresh `npm install` in a git clone resolves the same
toolchain the tests and `tsc` were verified against. Bump them deliberately in a normal
commit; a Pi host bump is a real change.

## Lockstep Invariant Enforcement
One number, one place. The root `package.json` `version` is authoritative; `sync-versions.js`
stamps it onto every `packages/*` manifest and rewrites each intra-monorepo range to
`^<version>`, printing the per-package diff it applied. `--check` (`npm run versions:check`)
computes the same diff without writing and exits 1 listing every mismatch — CI runs that,
so the invariant stays enforced where it matters and the edit path stays one file.

The direction used to be reversed: 12 hand-written versions had to agree, and drift exited 1
with "bump every package.json by hand, then re-run". That turned one stale number into a
manual repair across twelve, and it only existed because upstream published each package to
npm under its own number — which this fork does not do. A `"*"` peer is deliberately
**untouched** in both modes: rewriting one would smuggle a range into a field that exists to
say "whatever the host or sibling provides".

## Diff-Aware Write (Idempotent)
Both steps are **idempotent**: a manifest is written only when its version or one of its
intra-monorepo ranges would change, in tab-indented JSON + trailing newline (the repo's
`package.json` convention), so re-running on a synced tree produces zero file changes —
verified by an md5 round trip over all package manifests.

## Shell-outs
`sync-versions.js` and every guard are pure Node with no child processes. Keep new guards
shell-free: a guard that spawns a process inherits whatever toolchain the workspace happens to
resolve.

## Decision-Code Contamination Guard
`check-no-decision-codes.mjs` walks `packages/mono-subagent` and `packages/rpiv-advisor` (`*.ts` only, `node_modules` skipped) and exits 1 on any **parenthesized, case-sensitive** decision-code citation — `(C#|T#|D#|G#|FR#|A#|M#|L#-#|review I#|Slice N|Phase X|Problem N|Decision N|concern-X)`. Review-citation codes (`L#-#`, `review I#`) are additionally flagged anywhere *inside* a parenthesized run, so an article prefix (`(the pre-L4-01 behavior)`) cannot shelter them. The invariant: design-doc decision-codes live in `.artifacts/`, never in committed `.ts`. The parens + uppercase gate and `*.ts`-only scope are deliberate — they self-filter plan fixtures in test data and legit `.md` uses, so there is **no allowlist to maintain**.

## Host-Provided Dependency Guard
`check-host-provided-deps.mjs` walks the root manifest plus every `packages/*/package.json` (filesystem-driven, so a new package is covered on arrival) and exits 1 on any host-provided name in `dependencies` or `optionalDependencies`, or in `peerDependencies` under a range other than the required one: `">=1.8.0"` (the minimum Pi host) for the four `@earendil-works/pi-*` packages, `"*"` for every other host-provided name. Its `HOST_PROVIDED` set is a verbatim copy of the host's own `HOST_PROVIDED_EXTENSION_PACKAGES` (pi `dist/core/resource-loader.js`, including the legacy `@mariozechner/*` spellings and `@sinclair/typebox` next to `typebox`) — parity with the loader is the point: the host warns about this exact shape at startup, and an installed copy reachable by an unaliased path puts duplicate `typebox` / `pi-tui` instances in one process.

`devDependencies` are exempt by design — the root pins three host-provided packages (`pi-ai`, `pi-coding-agent`, `pi-tui`) and `typebox` exact so `tsc` and Vitest resolve the host's surface (see "Fresh-Resolution Hazard"), and no package ships them inside its own `dependencies`, so the extension loader never resolves them. Non-host-provided runtime helpers stay real `dependencies` entries: `@hs1n/rpiv-config` is one, and it is **not** in the host's alias table.

The second half scans `packages/**/*.ts` for `typebox` / `@sinclair/typebox` import specifiers — in `from "…"`, bare `import "…"`, and `require("…")` positions, including dynamic `import()` — and exits 1 on any subpath the host does not alias. The alias table covers exactly six keys: `typebox`, `typebox/compile`, `typebox/value`, and the same three under `@sinclair/typebox`. A bare `typebox` import is redirected to the bundled copy, but `typebox/guard`, `typebox/system`, `typebox/error` and friends resolve against whatever the package tree can reach — with a physical copy installed that is a second live instance, without one it is `ERR_MODULE_NOT_FOUND` at load. Both are runtime failures, so the manifest half alone is not a sufficient invariant. The `@earendil-works/pi-*` specifiers are deliberately **not** enumerated — the repo imports them bare and a host bump moves their subpaths along with them.

## Dependency-Ownership Guard
`check-unused-deps.mjs` answers a question the host-provided guard structurally cannot: not *whether* a declaration is the right shape, but *whose* it is. It walks the root manifest plus `packages/*/package.json`, and for every entry in `dependencies`, `peerDependencies` or `optionalDependencies` requires an import of that specifier — bare, subpath, static, `import()`, side-effect or `require()` — in the declaring package's own sources. One exemption: host-provided modules (their declaration is policy, and the other guard owns them). Tests do not count as use: a package imported only from `*.test.ts` is a devDependency wearing a runtime declaration.

The failure it catches is silent: to the next reader, an entry that nothing imports looks intentional.

## Root Manifest Guard
`check-manifest.mjs` reads each `packages/*/package.json` that exists. A package with a `pi.extensions` list is an extension package. Each of its entries must be in the root `pi.extensions` list as `./packages/<dir>/<entry>`. The root list must hold nothing else, no duplicate, and no path that does not exist. The `CORE="..."` line in `fork-pi-install.sh` must name the same set of directories. The guard compares sets, so the order of each list is free.

The failure it catches is silent. Pi treats a git clone's root as the package root, so the root list is the install. An extension package that is not in the list does not load, and Pi gives no warning.

## Load Probe and Latest-Pi Job
`smoke-load.mjs` (`npm run smoke:load`) imports each root `pi.extensions` entry through `jiti` and checks that the default export is a function. It does not start Pi and does not call the function. First it sets `HOME` to a new temp directory and removes `XDG_CONFIG_HOME` and `PI_CODING_AGENT_DIR`. Thus a module cannot touch the real user config at load time. It is not a guard. Thus it may import `jiti`, which comes through `@earendil-works/pi-coding-agent` and is not a root dependency. It does not replace the settings probe in `INSTALL-FORK.md`, which checks what a Pi settings file resolves.

The CI job `latest-pi` runs `npm ci`. Then it installs one version of four host packages with `--no-save`: the latest `@earendil-works/pi-coding-agent`, `pi-ai`, `pi-tui` and `pi-agent-core`. It fails if the installed version is not that version. Then it runs `tsc --noEmit`, `npm test`, `smoke:load` and `smoke:subagent`. Each of these runs if the install passed, so one failure does not hide the others. The job has `continue-on-error: true`: host drift is visible but does not block. The pinned 1.8.0 job is the gate. To bump the pins, follow `architecture.md` § Versioning, item 3.
