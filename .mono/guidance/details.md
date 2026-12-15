# pi-monocoque — layout and package roster

Reference material split out of `architecture.md`, which carries the rules that decide
whether a change is correct. Read this when you need to know
where something lives or what a package's role is.

## Layout

```
pi-monocoque/
├── packages/
│   ├── mono-subagent/            — The `Agent` tool: scout and worker subagents
│   ├── rpiv-<feature>/           — One Pi extension per directory; npm name @hs1n/rpiv-<feature> (module identity, not a registry entry — nothing is published)
│   ├── rpiv-config/              — Shared JSON config library; not a Pi extension
│   └── test-utils/               — Private workspace package: shared test fixtures (never installed into Pi)
├── skills/                       — The shipped skills: commit/, matt-pocock/, skill-master/, repo-5s/
├── test/                         — Repo-wide Vitest setup (homedir stub + env hygiene + pi-ai//compat mocks + beforeEach singleton resets)
├── scripts/                      — Repo guards (check-no-decision-codes.mjs, check-host-provided-deps.mjs, check-unused-deps.mjs) + sync-versions.js (lockstep writer: root version → all 7)
│                                 — fork additions: fork-pi-install.sh (local-path Pi install), fork-license-audit.mjs (dependency license inventory)
├── .mono/guidance/               — Committed guidance shadow tree; the only tracked dir under `.mono/`
├── .mono/artifacts/              — Gitignored local notes (research/)
├── vitest.config.ts              — Single Vitest runner; `include: ['packages/*/**/*.test.ts']`, setupFiles `['./test/setup.ts']`
├── tsconfig.base.json            — Single shared TS config; no per-package tsconfig.json
├── package.json                  — npm workspaces root + the root `pi` manifest (5 extensions + 4 skill paths) that makes `pi install git:<repo>` work
└── biome.json                    — Single shared lint/format config
```

## Private roster (today)

This fork deleted nine upstream packages. `FORK_NOTICE.md` lists them. The surviving private package is `test-utils` (`"private": true` — skips publish, otherwise follows the same lockstep rules).

## Adding a sibling package (checklist)

Every step is a place a new package silently fails to participate. No test covers the
root-manifest step, so check it by hand.

1. Create `packages/rpiv-<name>/` with `package.json` carrying the root version, `pi.extensions: ["./index.ts"]`, and the relevant `peerDependencies` (`pi-coding-agent`, `pi-tui`/`pi-ai` as needed; `"typebox": "*"` whenever the source imports `typebox` — host-provided packages are always peer-pinned `"*"`, never `dependencies`; and only the specifiers the host aliases: `typebox`, `typebox/value`, `typebox/compile`)
2. Author `.mono/guidance/packages/rpiv-<name>/architecture.md` for the new layer
3. Add `"test": "vitest run"` to the package `scripts` (the root `include` glob picks the file up; no per-package config)
4. Run `npm run versions:sync` — it stamps the root version onto the new manifest and rewires intra-monorepo deps
5. Add a `CHANGELOG.md` containing `## [Unreleased]`
6. Add the package's extension entry to the root `package.json` `pi.extensions`, or a git/root install will not load it. Add the directory to `CORE` in `scripts/fork-pi-install.sh` too
7. If the package owns module-level singleton state, export a reset and wire it into `test/setup.ts` `beforeEach` — and clear any `globalThis[Symbol.for(...)]` cache it owns (see `.mono/guidance/test/architecture.md`)
8. If the package consumes UI strings, declare `@hs1n/rpiv-i18n` in `peerDependencies` + `peerDependenciesMeta.optional: true` and call `registerStrings(<pkg-name>, byLocale)` at extension load

## Command rationale

- **`npx tsc --noEmit -p tsconfig.base.json`** is the read-only whole-tree typecheck.
  Use it when a check must not rewrite files.
- **`npm run check:files -- <paths...>`** is the path-scoped auto-fix lint form.
  It rewrites only the files that you name.

Full guard/versioning reference: `.mono/guidance/scripts/architecture.md` (rules, command
table) and `.mono/guidance/scripts/details.md` (per-guard mechanics). Test contract:
`.mono/guidance/test/architecture.md`.
