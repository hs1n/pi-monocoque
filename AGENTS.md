# pi-monocoque

This repo is an independent fork of `juicesharp/rpiv-mono`. It ships the `@hs1n/rpiv-*` Pi
extensions and some skills as a Pi source. This file is an index of pointers, not a manual. The
internal design notes are now in `docs/` and in `packages/<package>/docs/`. Pi loads this file,
but it does not load those notes. You must read them from disk.

## Before your first edit

- **Read `docs/architecture.md` from disk first.** It has the conventions and the
  commands whose *shape* is important. Other files have the details:
  - the rules for one package: `packages/<package>/docs/architecture.md`. Before you edit a
    package, read this file, if it exists. Some packages also have a `docs/details.md` with the
    module map.
  - the command table, one row per guard: `docs/scripts/architecture.md`
  - how each guard works: `docs/scripts/details.md`
  - the layout tree and the new-package checklist: `docs/details.md`
  - the test contract: `docs/test/architecture.md`
- **Before you change identity, names or provenance, read `FORK_NOTICE.md`.** This repo is a
  fork, not upstream. `rpiv`, `juicesharp` and the `@juicesharp` scope name the artifacts of
  upstream. Do not make anything in this repo look like the work of upstream. Do not send issues
  to upstream.
- **Before you name a concept or write a doc, read `CONTEXT.md`.** Some words have a narrower
  meaning here than in Pi or in the upstream docs: `sibling`, `profile`,
  `guidance` vs `details`, and `thoughts/`. Pi does not load `CONTEXT.md`, so you must read it
  yourself.
- **Before you write or rewrite a package `README.md`, read `docs/readme-standard.md`.** A README
  here is a front page, not a manual: the facts a reader needs to decide on `pi install` stay in
  it, and reference material moves to the package's `docs/`. Nothing else in the repo links to
  that standard — `docs/upstream/README.md` mentions it, but its relative link is broken by
  placement and that file is a frozen upstream record (`FORK_NOTICE.md`).
- **Before you change a guard, a gate or an outbound call, read `docs/security.md`.** It is the
  threat model: what each gate blocks, what the agent can bypass, and what is out of scope.
- **Before you install this repo into Pi, read `INSTALL-FORK.md`.** The repo has no publish
  path. Thus an npm install of an `@hs1n/rpiv-*` package name fails here.

## Subagents

Do not ask the user for permission before you dispatch a subagent. Dispatch it directly. The
three profiles and their meaning are in `CONTEXT.md`.

## Agent skills

### Issue tracker

Issues and specs are Markdown files under `.scratch/`. They are committed, not ignored. See
`docs/agents/issue-tracker.md`.

### Triage labels

The repo has five canonical triage roles, with their default strings, plus `done` for a finished
ticket. See `docs/agents/triage-labels.md`.

### Domain docs

The repo has one context: one root `CONTEXT.md`, and decisions under `docs/adr/`. See
`docs/agents/domain.md`.

## Checks that will fail your commit

The pre-commit hook runs these four checks. It also runs Biome and `tsc` through `npm run check`.
Know the checks before you commit, so you do not need a second attempt.

- `npm run check:decision-codes`: a committed `.ts` file under `packages/mono-subagent` or
  `packages/rpiv-advisor` must not cite a plan or decision code in parentheses, such as `(C2)` or
  `(Phase 3)`. State the contract in the comment. Do not cite such codes elsewhere either; only
  those two folders are checked.
- `npm run check:host-provided-deps`: an install-time dependency field must not hold a
  host-provided package (`typebox` or the four `@earendil-works/pi-*` packages). They are
  peer dependencies (`@earendil-works/pi-*` `>=1.8.0`, `typebox` `"*"`). An installed copy puts
  two live copies of one module in one process.
- `npm run check:unused-deps`: the package that imports a dependency declares it. A manifest
  must not declare a package that its own sources do not import. Host-provided names are the
  only exception.
- `npm run check:manifest`: the root `pi` manifest and the `CORE` list in
  `scripts/fork-pi-install.sh` must each list every extension package exactly once. When you add
  or remove an extension, update both lists.
