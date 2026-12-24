# 03: Install wiring, docs and lockstep metadata

**What to build:** Make both new packages part of the repo's install and documentation surface. The
root Pi manifest loads `./packages/mono-memory/index.ts`; the local install script keeps
`mono-memory` in its `CORE` list; both packages carry the lockstep version, a `CHANGELOG.md`, a
`README.md` and package guidance. `docs/details.md` lists the new packages in the layout tree.

**Blocked by:** 02: The memory tool

**Status:** done

- [x] Root `package.json` `pi.extensions` includes `./packages/mono-memory/index.ts`.
- [x] `scripts/fork-pi-install.sh` `CORE` includes `mono-memory`; `mono-memory-store` is not in `CORE` and has no `pi` field.
- [x] `npm run versions:sync` sets both package manifests to the root version and rewrites `@hs1n/mono-memory`'s dependency on `@hs1n/mono-memory-store` to `^<root version>`; `npm run versions:check` passes.
- [x] `npm install` updates and commits `package-lock.json` with the two new workspace links and the `@hs1n/mono-memory-store` dependency.
- [x] Each package has a `CHANGELOG.md` with `## [Unreleased]`.
- [x] `packages/mono-memory/README.md` uses the extension shape from `docs/readme-standard.md` (at most 150 lines) and states how to use the tool, the data location and entry expiry; `packages/mono-memory-store/README.md` uses the short internal shape (under 60 lines: what it provides, used by, conventions) and states the data location and expiry.
- [x] `packages/mono-memory-store/docs/architecture.md` documents its responsibility, module map, schema/retention rules and API, mirroring `mono-desk-store/docs/architecture.md`.
- [x] `packages/mono-memory/docs/architecture.md` documents the tool actions, session scoping, text-is-data rule, output envelope, connection lifecycle and the lack of a watcher/UI.
- [x] `docs/details.md` layout tree and roster describe `mono-memory` (extension) and `mono-memory-store` (library), and the root `README.md` package table gains rows for both.
- [x] Repo-wide package and extension counts are updated for the two new packages (17 packages, 12 extensions) in the root `README.md`, `docs/details.md`, `docs/architecture.md`, `docs/agents/domain.md`, `INSTALL-FORK.md` and the package README count lines.
- [x] `npm run check`, `npm test` and `npm run versions:check` pass.

## Comments

**Outcome.** Wired the root `pi` manifest, `scripts/fork-pi-install.sh` CORE, `package-lock.json`, package READMEs, CHANGELOGs and architecture docs; updated the layout and repo-wide counts (17 packages, 12 extensions). Verified with `npm run check`, `npm run check:decision-codes`, `npm run versions:check` and `npm test` (123 files / 2474 tests).
