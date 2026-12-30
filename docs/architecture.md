# pi-monocoque

Monorepo for the `@hs1n/rpiv-*` Pi plugins. Lockstep versions, single install,
no publish pipeline. Targets Pi Agent CLI
(`@earendil-works/pi-coding-agent`), not Claude Code.

> **This is a standalone fork, not upstream.** `hs1n/pi-monocoque`, forked from
> `juicesharp/rpiv-mono` and **frozen at that project's v2.13.8** (`2d88b79c`, 2026-10-12).
> The `upstream` remote was removed after the final sync: no merge path, none planned.
> Provenance, the MIT obligations that travel with it, and which names belong to upstream
> (`rpiv`, `juicesharp`, the `@juicesharp` scope — not ours): `FORK_NOTICE.md`.
>
> **Nothing is published to npm.** The repo installs into Pi as a Pi source —
> `pi install git:github.com/hs1n/pi-monocoque` — and Pi treats a cloned repo's ROOT as the
> package root with no subdirectory support, which is why the root `package.json` carries
> its own `pi` manifest (that field list IS the install). A live checkout is
> `pi install <checkout path>`; the per-package form is `scripts/fork-pi-install.sh`.
> `origin` is SSH (`git@github.com:hs1n/pi-monocoque.git`); to consult upstream, add it over
> HTTPS and cherry-pick a commit — never merge a branch. Install mechanics live in
> `INSTALL-FORK.md`.

The threat model (enforced gates, conventions, budgets, out of scope) is in `docs/security.md`.

Nothing loads this file for you. Read it from disk. Also read the guidance of the package that you
change, if it exists: `packages/<package>/docs/architecture.md`. The layout tree, the private
roster and the new-sibling checklist are in `docs/details.md`. The full command runbook is in
`docs/scripts/`, and the test contract is in `docs/test/`. Read them when you need the map rather
than the rules.

## Layout and build model
- **Build model**: `noEmit: true` everywhere — packages ship raw `.ts`, which Pi loads directly via the `pi` manifest. No `dist/`, one shared `tsconfig.base.json`, no per-package tsconfig.
- **Plugin discovery**: an extension package's `package.json` carries a `pi` field (`pi.extensions`, optionally `pi.skills`); Pi loads the default-exported function with an `ExtensionAPI`. The root manifest lists every extension plus the skill trees — a new extension package is invisible to a git/root install until it is added there. `npm run check:manifest` checks this, and `npm run check` runs it.
- **No opt-in extensions today**: each extension package is in the root `pi` manifest. This fork deleted nine upstream packages (`FORK_NOTICE.md`) — anything still naming them as present is stale.
- **Test runner**: one Vitest at repo root (`include: ['packages/*/**/*.test.ts']`), `test/setup.ts` runs once per worker before any test file imports. Test authoring contract: `docs/test/architecture.md`.

## Commands

Guard-by-guard runbook, exit contracts, and every fork-only script:
`docs/scripts/architecture.md` § Commands. The rows below are the ones whose
*shape* matters while editing.

| Command | Why this form |
|---|---|
| `npm run check` | guards → Biome `--write` → `tsc --noEmit`, whole tree. The pre-commit gate |
| `npx tsc --noEmit -p tsconfig.base.json` | Read-only typecheck, no formatter side effects — for probes that must not rewrite files |
| `npm run check:files -- <paths...>` | Path-scoped Biome auto-fix; rewrites ONLY the paths given |
| `npm test` / `npm run coverage` | Vitest at root / with V8 coverage (the pre-push gate) |
| `npm run versions:sync` / `versions:check` | Root `version` → all 22 packages + intra-monorepo ranges (writes) / verify only (CI) |
| `pi install git:github.com/hs1n/pi-monocoque` | Install as a Pi source; `pi install <checkout path>` for a live tree |

Husky hooks (local-only):
- `pre-commit` — `check:decision-codes` (fail-fast) → `npm run check`; restages files biome may have rewritten
- `pre-push` — `npm run coverage` with a cleared `coverage/.tmp`, retried once: the v8 provider merges one temp file per test file and a worker recycled under load can leave one missing (`ENOENT coverage/.tmp/coverage-<n>.json`), which would abort an unrelated push. Only that `ENOENT` signature gets the retry. Any other failure aborts the push at once.

## Conventions

- **Lockstep versions, one source of truth**: the root `package.json` `version` is authoritative; `npm run versions:sync` writes it into every `packages/*` manifest and rewrites intra-monorepo ranges to `^<version>` (`versions:check` in CI). Bump ONE file, never a package. **Naming**: directory `rpiv-<feature>` ↔ npm name `@hs1n/rpiv-<feature>` — module identity and import specifier, not a registry entry. A package added by this fork uses `mono-<feature>` ↔ `@hs1n/mono-<feature>` (`mono-subagent`, `mono-edit-guard`, `mono-bash-guard`, `mono-guard-rules`, `mono-desk`, `mono-desk-store`, `mono-memory`, `mono-memory-store`, `mono-store-kit`, `mono-sidecall`, `mono-turn-kit`, `mono-statusline`, `mono-timestamps`, `mono-goal`, `mono-autoname`, `mono-loop`).
- **No extension imports another extension at load time.** Each one must load alone. No package declares an optional sibling dependency today: `mono-subagent` matches `rpiv-web-tools` by resolved extension path so its read-only children can keep that extension, but it does not import it or declare it in a manifest. To add a real optional sibling, use a `peerDependencies: "*"` entry with `peerDependenciesMeta.optional: true`, behind a guarded dynamic import. Shared code goes into a library package such as `rpiv-config`, `mono-store-kit` or `mono-sidecall` (`docs/adr/0001`).
- **Host-provided packages are always peer dependencies, never `dependencies`** — Pi ships four `@earendil-works/pi-*` packages (`ai`, `agent-core`, `coding-agent`, `tui`) plus `typebox` and aliases the bare specifier; an installed copy puts two live copies of one module in a process. `typebox` is pinned to `"*"`; the four `@earendil-works/pi-*` peers carry `>=1.8.0` (enforced by `check:host-provided-deps`). Also import only the specifiers the host aliases (`typebox`, `typebox/value`, `typebox/compile`). Rationale, the alias table, and the `jiti` exception: `docs/scripts/details.md` § Host-Provided Dependency Guard.
- **Whoever imports declares** — a manifest may not claim a package its own sources never import; enforced by `check:unused-deps`.
- **`type: "module"` everywhere**, Node16 resolution, relative imports carry `.js` from `.ts` source; tests co-locate as `*.test.ts`.
- **No decision-code citations in committed `.ts`** — state the contract in place, never cite parenthesized plan/phase codes such as `(C2)` or `(Phase 3)`. `check:decision-codes` enforces it in `packages/mono-subagent` and `packages/rpiv-advisor` only (`GUARDED_DIRS`).

## Skill ownership

Two skill sources ship here, 9 skills in total:

- `skills/matt-pocock/` — eight skills of Matt Pocock, **vendored verbatim** except for four files (`grilling`, `triage`, `grill-me` and `improve-codebase-architecture`; MIT, `LICENSE` travels with it).
- `skills/skill-master/` — a Pi-native fork of Anthropic's `skill-creator`.

**Keep one copy per name.** Pi resolves a skill by its name, and an installed package has the
lowest precedence (`<cwd>/.pi/skills > <cwd>/.agents/skills > ~/.pi/agent/skills >
~/.agents/skills > installed package`; the project folders only in a trusted project). A copy at a higher level hides the bundled body, and no
check in this repo reports it.

**6 of the 9 skills are model-invocable**: `skill-master` and 5 matt skills
(`codebase-design`, `diagnosing-bugs`, `domain-modeling`, `grilling`, `writing-for-agents`). The other 3
carry `disable-model-invocation: true` and are reachable only through `/skill:<name>`. That split
is intentional.

The repo's own `CONTEXT.md`, `docs/adr/`, `docs/agents/` and `.scratch/` follow the formats of the
matt skills — keep them current rather than reading them as upstream residue.

Full entries: `CONTEXT.md` § Skill ownership.

<important if="you are touching tool registration, schemas, or session hooks anywhere in the monorepo">
## Cross-Package Pi Conventions
- Tool params via the standalone `typebox` package (`import { Type } from "typebox"`) `Type.Object({...})`; the `description` field doubles as LLM-facing prompt copy.
- Tool result envelope: `{ content: [{ type: "text", text }], details: <typed object> }` — `details` is the persisted replay snapshot: replay handlers walking the session branch (e.g. rpiv-todo's `replayFromBranch()`, wired to `session_start` / `session_compact` / `session_tree`) rebuild module state from it after compaction or `/reload`.
- Tools with a stable result shape declare `outputSchema` and return a matching JSON `structuredContent` for programmatic callers (codemode); it mirrors the JSON shape of `details` with absent optional keys omitted and is present on in-band error results too.
- Tool error result contract: an error is either thrown (the host turns it into `isError: true` with empty `details`; `rpiv-web-tools` keeps this path — see [ADR-0015](./adr/0015-web-tools-errors-stay-thrown.md)) or returned with `isError: true` plus a typed `details.error` string — never a success-shaped envelope where the model only sees error prose. `advisor`, `todo` and `ask_user_question` prefix the error `content` with `Error: `; `Agent` and thrown errors carry the message text directly. In-band error results set `details.error` and `isError: true`; user declines (e.g. ask_user_question) are not errors.
- A side call outside the main transcript (`rpiv-advisor`, `mono-goal`, `mono-autoname`) uses the host's auth-aware `ModelRuntime.completeSimple` facade, from the runtime-private `runtime` slot of `ctx.modelRegistry`. Every Pi >= 1.8.0 host has it. `resolveSideCall(modelRegistry)` in `@hs1n/mono-sidecall` returns that bound method, or `undefined` when the slot is missing; `mono-subagent/pi-compat.ts` keeps its separate `streamSimple` probe (ADR-0002). The caller passes only `{ signal, reasoning }` (and `sessionId` where a provider needs one), never explicit `apiKey`/`headers`, which would bypass the credential-derived baseUrl.
- A side call or child run records what it spent through `recordSideCallUsage(pi, { kind, provider, model, usage, note })` from `@hs1n/mono-sidecall` (`kind`: `"subagent"` in `mono-subagent`, `"advisor"` in `rpiv-advisor`, `"goal"` in `mono-goal`, `"autoname"` in `mono-autoname`). Each caller computes the final `provider`/`model` with its own fallback chain. The entry does not enter the LLM context, but the footer cost, the session totals and the `/session` per-model breakdown count it. The call is best effort: a host without `appendUsage`, or a throwing one, never fails the run.
- System prompts loaded once at module init via `loadPromptText(new URL("./prompts/X.txt", import.meta.url))` from `@hs1n/mono-sidecall` — ESM-safe, cache-stable, and each package keeps ownership of its `prompts/` files.
- Sibling-owned widget pattern: `setWidget(KEY, factory, { placement: "aboveEditor" })` register-once + `tui.requestRender()` on update — see `packages/rpiv-todo/docs/architecture.md`. `mono-statusline` uses the same pattern with `placement: "belowEditor"` — see [ADR-0016](./adr/0016-the-statusline-is-a-below-editor-widget.md).
- For tool-specific patterns, read the guidance of that package, if it exists: `packages/<package>/docs/architecture.md`.
</important>
