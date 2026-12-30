# Fork notice

This repository is a **personal fork** of **rpiv-mono**. [@hs1n](https://github.com/hs1n)
maintains it. The upstream author **does not endorse or support** this fork, and the fork has
no affiliation with the upstream author.

| | |
| --- | --- |
| Upstream | `juicesharp/rpiv-mono` on GitHub |
| Upstream author | Sergii Guslystyi ([@juicesharp](https://github.com/juicesharp), [rpiv-pi.com](https://rpiv-pi.com)) |
| This fork | https://github.com/hs1n/pi-monocoque |
| Forked from | `main` @ `d74b1c99830a565f3df3f37e0a36616d17ffc574` (v2.11.x) |
| Upstream merged through | `main` @ `2d88b79c`: v2.13.8, 2026-10-12 (the final sync; the remote was removed after it) |
| Current version | 4.0.0 |
| License | MIT. See [`LICENSE`](./LICENSE) and `packages/*/LICENSE` |

The fork is an independent project, not a tracking fork. It has no upstream remote and no merge
path. To examine an upstream commit later, cherry-pick that one commit. Do not merge an upstream
branch.

## License and attribution

Upstream uses the MIT license. The MIT terms are the only condition on reuse. This fork
satisfies them because it **keeps each upstream copyright notice and license text unchanged**:

- `LICENSE` (root)
- `packages/*/LICENSE`: **11 files today**, and 12 at the fork point. The fork deleted eight of
  them with their packages: `rpiv-site`, `rpiv-voice`, `rpiv-warp`, (in 3.0.0)
  `rpiv-workflow` and `rpiv-btw`, and (after 4.0.0) `rpiv-pi`, `rpiv-args`
  and `rpiv-i18n`. It added seven, for `mono-subagent`, `mono-edit-guard`, `mono-bash-guard`,
  `mono-statusline`, `mono-timestamps`, `mono-goal` and `mono-autoname`. `rpiv-telemetry`,
  `rpiv-config`, `mono-guard-rules`, `mono-desk`, `mono-desk-store`, `mono-memory`,
  `mono-memory-store`, `mono-store-kit`, `mono-sidecall`, `mono-loop` and `test-utils` never had
  one; the root `LICENSE` covers them.

`mono-subagent` and `mono-edit-guard` were built on upstream code, and their manifests carry
`author: hs1n` and a `contributors` entry for juicesharp. `mono-statusline` came from the fork's
own `pi-statusline` repository and keeps that package's MIT notice, naming Chase L. Thus the
metadata records upstream authorship where it exists, not only in `LICENSE`. Some newer packages
carry the `contributors` entry by convention.

A **second, unrelated MIT grant** covers `skills/matt-pocock/`. These files are eight
engineering skills of Matt Pocock, copied from [`mattpocock/skills`](https://github.com/mattpocock/skills).
The files do not belong to upstream or to this fork. Their `LICENSE` stays with them. Four files
in that set **are** changed. `grilling/SKILL.md` has a paragraph from this fork that copies its
design tree into the Pi `todo` tool. `triage/SKILL.md` has a changed line: it reads
`docs/agents/`, or asks the user, where upstream names a setup skill that is not here.
`grill-me/SKILL.md`, `improve-codebase-architecture/SKILL.md` and `triage/SKILL.md` load the skills
they name by reading their `SKILL.md`, where upstream calls a Skill tool that Pi does not have.
Thus, an update must copy the other four skills verbatim and then apply these edits again. The
`README.md` and `PROVENANCE.json` of that directory record the edits and the skills that the fork
does not vendor.

A **third-party Apache-2.0 grant** covers `skills/skill-master/`. It is a **changed derivative**
of the `skill-creator` skill by Anthropic, from the `claude-plugins-official` plugin marketplace
of Claude Code. Its `LICENSE.txt` stays with it, and its `README.md` states each change, as
Apache-2.0 §4(b) requires for a changed copy.

The changes of this fork do not replace or relicense the upstream parts. If you distribute this
work again, you must keep the same notices.

## Where the changes are recorded

This file does not list the changes of the fork. Look here instead:

- each package's `CHANGELOG.md`: the changes to that package, marked **Fork:**
- [`docs/adr/`](./docs/adr/): the decisions, such as the removal of the workflow runtime
- the git history: everything, including the repo-level changes

These upstream parts are **gone** from this fork:

- the packages `rpiv-args`, `rpiv-btw`, `rpiv-i18n`, `rpiv-pi`, `rpiv-site`,
  `rpiv-telemetry`, `rpiv-voice`, `rpiv-warp` and `rpiv-workflow`. To add one again, use `git revert` on its deletion.
- nine of the ten search providers of `rpiv-web-tools`. Tavily is the one that stays
- the site deploy and `packages/rpiv-site/public/CNAME`, so this fork claims no domain
- the skill `commit`, a rewrite of the upstream `commit` skill ([ADR 0013](./docs/adr/0013-the-commit-and-repo-5s-skills-are-deleted.md))
- the npm release pipeline, so nothing here is published
- the Codecov upload in CI, which needed the OIDC identity of upstream

## Names and trademarks

`rpiv`, `rpiv-pi`, `juicesharp`, `rpiv-pi.com` and the npm scope **`@juicesharp`** identify the
upstream project and its author. This fork:

- uses its own scope **`@hs1n`** for the packages that it builds, and publishes **nothing**.
- does **not** operate `rpiv-pi.com`.
- does not show itself as the upstream project. For this reason, the names that users and the
  model see say `mono`. The package names still say `rpiv`. The old runtime names do not work since
  4.0.0.

Some files describe *upstream*, and they can still name `rpiv`, `@juicesharp` and the upstream
repo: this notice, `docs/architecture.md`, the `CHANGELOG.md` bodies, `docs/upstream/`
and `docs/adr/`. Do not rename these mentions.

The GitHub repository name `pi-monocoque` is intentionally different from the upstream name.

## Upstream prose in this repository

The upstream README and roadmap are kept verbatim at `docs/upstream/`, so attribution stays
complete. The package READMEs and docs started from upstream prose, and the fork rewrote them to
describe the fork. Some sections in `docs/upstream/` give the views of the **upstream author**,
for example *Roadmap* and *Who built this*. The fork keeps them for provenance. They are not an
endorsement, and they do not state the position of this fork.

## Data flows you should know about

The web tools and the advisor come from upstream. The fork added `mono-subagent`,
`mono-edit-guard`, `mono-bash-guard`, `mono-statusline`, `mono-timestamps`, `mono-goal`,
`mono-autoname`, `mono-desk`, `mono-desk-store`, `mono-memory`, `mono-memory-store`,
`mono-store-kit`, `mono-sidecall` and `mono-loop`. `mono-loop` sends its prompts only to the
session model, as a typed prompt; it adds no outbound flow.
`mono-statusline` runs only local `git status`; it sends nothing to a remote. `mono-timestamps`
adds local display prefixes; it sends nothing to a remote. The desk and the memory store are local
SQLite files under `~/.local/share/mono-desk/` and `~/.local/share/mono-memory/`; nothing is sent
to a remote. `mono-sidecall` makes no call of its own; it holds the runtime lookup, usage
recording and prompt loading that the side-call extensions share. If you run the software, know these facts:

- `web_search` sends each query to Tavily, with your own API key.
- `web_fetch` gets each URL directly from its host. If you turn on the GitHub interceptor, it also
  uses the GitHub API and `git clone`.
- If you select a reviewer with `/advisor`, each `advisor` call sends the full conversation to the
  provider of that model.
- `mono-goal` sends data to the provider of its judge model, which you set as `judgeModel`. That
  model must differ from the session model, so this can be a second provider. Each check sends the
  goal title, the criteria, the earlier verdicts and the final assistant text. It also sends the
  tool calls of the run, with their arguments and results. The tool results can hold file contents and command
  output. The evidence is capped at 24 000 characters per check. A goal with only command criteria
  sends nothing: `mono-goal` runs those commands locally and reads their exit codes.
- `npm run eval:goal-judge` sends the hand-made cases in `packages/mono-goal/eval/cases/` to the
  model you name with `--model`. No session data is sent.
- `mono-autoname` sends the first prompt of an unnamed session, capped at 4000 characters, to the
  provider of the current session model, for one title.
- Pi and the subagents of `mono-subagent` send your source code and prompts to the model provider
  that you select.

The terms and the privacy policy of each third party apply.

## Third-party licenses

MIT covers the code of upstream. It does not cover the dependency tree. Run the audit after
`npm install`, and again after a dependency change:

```
node scripts/fork-license-audit.mjs .
```

**Today**: 228 entries: MIT 149 · Apache-2.0 41 · BSD-3-Clause 15 · ISC 14 ·
BlueOak-1.0.0 3 · MIT OR Apache-2.0 2 · MPL-2.0 2 · 0BSD 1 · Unlicense 1. The fork point had 633.

**Two** entries are flagged: `lightningcss@1.33.0` and its platform binary (`lightningcss-linux-x64-gnu@1.33.0` on Linux). Both
use MPL-2.0, and both come through `vitest → vite`, a test-only dependency. MPL-2.0 is copyleft at the
file level. This fork does not change or distribute these files, so no obligation applies. The
three entries that the fork-point audit flagged (LGPL-3.0, OFL-1.1 and one with no license) were
all `rpiv-site` dependencies, and they are gone with it.

## Support and warranty

Upstream has no obligation to support this fork. Do not send issues about this fork to upstream.
The MIT warranty disclaimer applies: this software is provided "as is", without warranty of any
kind.
