# pi-monocoque — layout and package roster

Reference material split out of `architecture.md`, which carries the rules that decide
whether a change is correct. Read this when you need to know
where something lives or what a package's role is.

## Layout

```
pi-monocoque/
├── packages/
│   ├── mono-subagent/            — The `Agent` tool: scout, reviewer and worker subagents
│   ├── mono-edit-guard/          — Blocks oversized or repeated `edit` / `write` calls
│   ├── mono-bash-guard/          — Blocks dangerous `bash` commands and paths outside the project root (main session)
│   ├── mono-desk/                — The `desk` tool: raise decisions and track workstreams on the shared desk; resumes on an answer
│   ├── mono-statusline/          — A compact status line: Git status, turn timing and tool statistics
│   ├── mono-timestamps/          — Message timestamps: [HH:mm] transcript prefixes for persisted user/assistant text
│   ├── mono-goal/                — `/goal`: sets a goal, checks the final output after each settled run and continues the agent up to N times
│   ├── mono-memory/              — The `memory` tool and `/memory` command: save, read, search, delete and clear short-lived working knowledge shared across Pi sessions
│   ├── mono-autoname/            — Automatic session titles: names an unnamed session from its first prompt with one small model side call
│   ├── mono-loop/                — `/loop`: repeats one prompt on a timer or self-paced, within turn, time, failure and spend limits
│   ├── rpiv-<feature>/           — One Pi extension per directory; npm name @hs1n/rpiv-<feature> (module identity, not a registry entry — nothing is published)
│   ├── rpiv-config/              — Shared JSON config library; not a Pi extension
│   ├── mono-guard-rules/         — Shared guard rules (bash commands, paths, edit size/repeat); not a Pi extension
│   ├── mono-desk-store/          — Local SQLite store for decisions and workstreams shared across Pi sessions; not a Pi extension
│   ├── mono-memory-store/        — Local SQLite store for short-lived working memory shared across Pi sessions and local agents; not a Pi extension
│   ├── mono-store-kit/           — Shared SQLite bootstrap, path, text and validation helpers for the store packages; not a Pi extension
│   ├── mono-turn-kit/            — The scheduler for automatic turns (idle check, priority, session budget); not a Pi extension
│   ├── mono-sidecall/            — Shared side-call plumbing (runtime facade lookup, guarded usage recording, prompt loading); not a Pi extension
│   └── test-utils/               — Private workspace package: shared test fixtures (never installed into Pi)
├── skills/                       — The shipped skills: matt-pocock/, skill-master/
├── test/                         — Repo-wide Vitest setup (homedir stub + env hygiene + pi-ai//compat mocks + beforeEach singleton resets)
├── scripts/                      — Repo guards (check-no-decision-codes.mjs, check-host-provided-deps.mjs, check-unused-deps.mjs) + sync-versions.js (lockstep writer: root version → all 22)
│                                 — fork additions: fork-pi-install.sh (local-path Pi install), fork-license-audit.mjs (dependency license inventory)
├── docs/                         — Repo-wide guidance (architecture.md, details.md, scripts/, test/), adr/, agents/, upstream/ and readme-standard.md. Package notes are in `packages/<package>/docs/`
├── .artifacts/                   — Gitignored local notes (research/)
├── vitest.config.ts              — Single Vitest runner; `include: ['packages/*/**/*.test.ts']`, setupFiles `['./test/setup.ts']`
├── tsconfig.base.json            — Single shared TS config; no per-package tsconfig.json
├── package.json                  — npm workspaces root + the root `pi` manifest (14 extensions + 2 skill paths) that makes `pi install git:<repo>` work
└── biome.json                    — Single shared lint/format config
```

## Private roster (today)

This fork deleted nine upstream packages. `FORK_NOTICE.md` lists them. The surviving private package is `test-utils` (`"private": true` — skips publish, otherwise follows the same lockstep rules).

## Adding a sibling package (checklist)

If you miss a step that applies, the new package can silently fail to participate. `npm run check`
runs `check:manifest`, which fails when step 6 is missing.

1. Create `packages/mono-<name>/` (a fork package; `rpiv-*` names are upstream's) with `package.json` carrying the root version, `pi.extensions: ["./index.ts"]`, and the relevant `peerDependencies` (`pi-coding-agent`, `pi-tui`/`pi-ai` as needed; `"typebox": "*"` whenever the source imports `typebox` — host-provided packages are always peer dependencies, never `dependencies` (`@earendil-works/pi-*` `>=1.8.0`, `typebox` `"*"`); and only the specifiers the host aliases: `typebox`, `typebox/value`, `typebox/compile`)
2. When needed, write design notes in `packages/mono-<name>/docs/`
3. Add `"test": "vitest run"` to the package `scripts`, and a `vitest.config.ts` that re-exports the root config (copy another package's), so a run from the package directory still isolates `HOME`
4. Run `npm run versions:sync` — it stamps the root version onto the new manifest and rewires intra-monorepo deps
5. Add a `CHANGELOG.md` containing `## [Unreleased]`
6. Add the package's extension entry to the root `package.json` `pi.extensions`, or a git/root install will not load it. Add the directory to `CORE` in `scripts/fork-pi-install.sh` too
7. If the package owns module-level singleton state, export a reset and wire it into `test/setup.ts` `beforeEach` — and clear any `globalThis[Symbol.for(...)]` cache it owns (see `docs/test/architecture.md`)

## Command rationale

- **`npx tsc --noEmit -p tsconfig.base.json`** is the read-only whole-tree typecheck.
  Use it when a check must not rewrite files.
- **`npm run check:files -- <paths...>`** is the path-scoped auto-fix lint form.
  It rewrites only the files that you name.

Full guard/versioning reference: `docs/scripts/architecture.md` (rules, command
table) and `docs/scripts/details.md` (per-guard mechanics). Test contract:
`docs/test/architecture.md`.
