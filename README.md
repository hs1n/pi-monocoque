# pi-monocoque

pi-monocoque is a monorepo of [Pi Agent](https://github.com/badlogic/pi-mono) extensions.
It holds fourteen extensions and 9 skills. It has 22 packages with lockstep versions. You install it into Pi as a Pi source.

**This repo is a personal fork** of the rpiv-mono project by Sergii Guslystyi.
[@hs1n](https://github.com/hs1n) maintains it. The fork started from upstream v2.13.8, and it is
now at 4.0.0. The fork has no upstream remote and no merge path. It does not adopt later upstream
work. The upstream author does not endorse or support this fork.

[FORK_NOTICE.md](./FORK_NOTICE.md) has the MIT obligations, the names policy and the data flows.
Each package's `CHANGELOG.md` lists the changes. The upstream README is kept at
[docs/upstream/README.md](./docs/upstream/README.md).

## Install

Nothing in this repo is published to npm. `pi install git:...` works because the monorepo root
declares a `pi` manifest. The manifest lists fourteen extensions and two skill paths. Pi reads it
after the clone.

```sh
# the whole set, as a Pi source
pi install git:github.com/hs1n/pi-monocoque
```

The `Agent` tool comes from `mono-subagent` in this repo. If an older install left
`@tintinweb/pi-subagents` behind, run `pi remove npm:@tintinweb/pi-subagents`: both register a
tool named `Agent`.

Restart Pi, or run `/reload` in a running session. To develop against a live checkout, run
`pi install /path/to/pi-monocoque`. Pi records the path and does not copy it, so your edits
apply on `/reload`. [INSTALL-FORK.md](./INSTALL-FORK.md) gives all the install routes: live
checkout, the install script, and verification.

## Packages

| Package | Role |
| --- | --- |
| [`mono-subagent`](./packages/mono-subagent) | `Agent`: a lightweight subagent tool with three profiles — `scout` and `reviewer` (read-only) and `worker` (writes files). |
| [`mono-edit-guard`](./packages/mono-edit-guard) | Blocks an `edit` or `write` call that is too large or has repeated lines, so the model splits the change. |
| [`mono-bash-guard`](./packages/mono-bash-guard) | Blocks dangerous `bash` commands and paths outside the project root in the main session. |
| [`mono-desk`](./packages/mono-desk) | `desk` and `/desk`: agents raise decisions and track workstreams on one local desk that every session shares; you answer from any session, and the asking session resumes. |
| [`mono-memory`](./packages/mono-memory) | `memory` and `/memory`: save, read, search and forget short-lived working knowledge shared across Pi sessions and local agents; `/memory` browses, deletes or clears entries. Entries expire after 48 hours by default. |
| [`mono-statusline`](./packages/mono-statusline) | A compact status line with Git status, turn timing and tool execution statistics. |
| [`mono-timestamps`](./packages/mono-timestamps) | `[HH:mm]` timestamps on persisted user and assistant messages. |
| [`mono-goal`](./packages/mono-goal) | `/goal`: sets a goal and checks it after each settled run with a side model call, continuing the agent until the goal is met or the continuation limit is reached. |
| [`mono-autoname`](./packages/mono-autoname) | Automatically names an unnamed session from its first prompt with a short model-generated title, so `/resume` shows the task instead of the raw prompt. |
| [`mono-loop`](./packages/mono-loop) | `/loop`: sends one prompt again on a timer, or at a delay that the model picks. It stops at its turn, time, failure and spend limits. |
| [`rpiv-ask-user-question`](./packages/rpiv-ask-user-question) | `ask_user_question`: a structured questionnaire, so the agent asks and does not guess. |
| [`rpiv-todo`](./packages/rpiv-todo) | The `todo` tool, `/todos`, and a live overlay that stays after `/reload` and compaction. |
| [`rpiv-advisor`](./packages/rpiv-advisor) | `advisor`: sends the conversation to a stronger reviewer model. On trial. |
| [`rpiv-web-tools`](./packages/rpiv-web-tools) | `web_search` with Tavily, and `web_fetch` with plain HTTP. |
| [`rpiv-config`](./packages/rpiv-config) | Shared JSON config I/O for the siblings, with XDG paths. It is not a Pi extension. |
| [`mono-guard-rules`](./packages/mono-guard-rules) | Shared bash-command and path guard rules, and the guard config parsers, for `mono-bash-guard`, `mono-edit-guard`, `mono-subagent` and `mono-goal`. It is not a Pi extension. |
| [`mono-desk-store`](./packages/mono-desk-store) | A local SQLite store for the decisions and workstreams one person tracks across Pi sessions. It is not a Pi extension. |
| [`mono-memory-store`](./packages/mono-memory-store) | Local SQLite store for short-lived working memory shared across Pi sessions and local agents. It is not a Pi extension. |
| [`mono-store-kit`](./packages/mono-store-kit) | Shared SQLite bootstrap, path, text and validation helpers for the store packages. It is not a Pi extension. |
| [`mono-turn-kit`](./packages/mono-turn-kit) | The scheduler that starts each automatic turn: idle check, priority order and a session budget (ADR-0025). It is not a Pi extension. |
| [`mono-sidecall`](./packages/mono-sidecall) | Shared side-call plumbing for the side-call and usage consumers: runtime facade lookup, guarded usage recording and prompt loading. It is not a Pi extension. |
| `test-utils` | Shared test fixtures. Private, workspace-only. |

## Skills

| Path | What it holds |
| --- | --- |
| [`skills/matt-pocock`](./skills/matt-pocock) | Eight engineering skills by Matt Pocock, for example `diagnosing-bugs` and `codebase-design`. |
| [`skills/skill-master`](./skills/skill-master) | Makes and improves skills. A changed copy of `skill-creator` by Anthropic. |

Start a skill with `/skill:<name>`. The agent can also select 6 of the 9 skills itself.

The skill pipeline (`rpiv-pi`) and the argument resolver were removed
([ADR 0008](./docs/adr/0008-the-pipeline-advisor-and-args-are-deleted.md)). The localization SDK,
nine search providers and 18 skills were also removed
([ADR 0009](./docs/adr/0009-one-search-provider-english-only-eight-skills.md)). The advisor was removed and
is back for a trial ([ADR 0010](./docs/adr/0010-the-advisor-is-back-for-a-trial.md)).

## Working on this repo

```sh
npm install
npm run check        # host-provided-deps, unused-deps and manifest guards + Biome + tsc
npx vitest run       # 146 files / 3143 tests
npm run coverage     # what the pre-push hook runs
```

- No build step: the packages ship raw `.ts`, and Pi loads them directly.
- The root has one Vitest runner, one Biome config and one `tsconfig.base.json`.
- Husky checks commits (`check:decision-codes` → `check`). It runs full coverage before a push.
- One source sets the lockstep version. Bump the root `package.json`, then run
  `npm run versions:sync`. It writes the version to all 22 packages. CI runs
  `npm run versions:check`.
- The internal design notes start at [docs/architecture.md](./docs/architecture.md). Pi does not
  load them. Read that file before you change the repo.

More docs:

- [docs/upstream/](./docs/upstream): the upstream text, kept verbatim.
- [INSTALL-FORK.md](./INSTALL-FORK.md) and [FORK_NOTICE.md](./FORK_NOTICE.md).
- [packages/mono-subagent/](./packages/mono-subagent): subagents and the model config.

## License

MIT. The fork keeps the upstream copyright notices and license texts unchanged. See
[LICENSE](./LICENSE) and `packages/*/LICENSE`. Where a manifest carries a `contributors` entry
for the upstream author, it also records upstream authorship.
