# Installing this repo into Pi

This repo is a 20-package monorepo with npm workspaces. You install it into Pi as a **Pi
source**, not as a registry package. The repo has no publish path, and npm has no `@hs1n/*`
entries for it. Select one of these three install routes:

| You want | Command |
| --- | --- |
| To use it | `pi install git:github.com/hs1n/pi-monocoque` |
| To develop it (`/reload` applies your edits) | `pi install /path/to/pi-monocoque` |
| Each package as a separate entry | `scripts/fork-pi-install.sh` |

Each route includes `@hs1n/mono-subagent`, which supplies the `Agent` tool. No third-party
package is needed. If an older install left `@tintinweb/pi-subagents` behind, run
`pi remove npm:@tintinweb/pi-subagents`: both packages register a tool named `Agent`.

Install **one** route only. Do not install two routes together. If Pi loads the same extension
two times, the extension registers its tools two times.

## Why you can install the monorepo root

The Pi `git:` source clones the repo and uses the **clone root** as the package root. It does
not support subdirectories. (`hosted-git-info` v9 drops `/tree/<ref>/<subdir>`, and
`parseGitUrl` keeps only `user/project` and `committish`.) Resource discovery then reads the
`pi` manifest in `<root>/package.json`. If no manifest exists, it reads the conventional
`<root>/{extensions,skills,prompts,themes}` directories:

```js
collectPackageResources(packageRoot) {
  if (readPiManifest(join(packageRoot, "package.json"))) { … }
  for (type of ["extensions", "skills", "prompts", "themes"])
    if (existsSync(join(packageRoot, type))) { … }
}
```

For this reason, the root `package.json` has a `pi` manifest. The manifest lists the thirteen
extensions and the skill paths (`skills/matt-pocock` and `skills/skill-master`).
This has two results:

- **The manifest of each package stays independent.** Pi loads each extension from its
  package directory, so a root install does not flatten the packages.
- **`prepare` must not fail under `npm install --omit=dev`.** Pi installs the dependencies of
  the clone with `npm install --omit=dev --legacy-peer-deps`. (pnpm uses `--prod`, and bun
  uses `--omit=dev --omit=peer`.) For this reason, the root `prepare` is `husky || true`.
  Husky is a devDependency, so a bare `husky` fails there. If `prepare` fails, the full
  install fails.

## Install

```bash
# 1. Use it. Pi clones the repo, installs the prod deps of the clone, and reads the root pi manifest.
pi install git:github.com/hs1n/pi-monocoque

# 2. Restart Pi, or run /reload in a running session.
```

To update, run `pi update git:github.com/hs1n/pi-monocoque`. It pulls and installs again. To
update all installed packages, run `pi update --extensions` (`pi update --all` also updates Pi;
a bare `pi update` updates Pi only).

### Develop it

A local-path install points at your working copy, so your edits are live:

```bash
cd /path/to/pi-monocoque
npm install                                  # workspace deps link from here
pi install /path/to/pi-monocoque             # the same root pi manifest
```

`pi install` records the path and does not copy it. `/reload` applies your edits with no new
install. To remove it, run `pi remove /path/to/pi-monocoque`.

### Install each package from its path

`scripts/fork-pi-install.sh` installs the thirteen extension packages that the root manifest loads.
It installs each package from its package path, as a separate Pi entry. It does not install the
skills under `skills/`. Only a root install gives you those:

```bash
scripts/fork-pi-install.sh                 # global
scripts/fork-pi-install.sh -l              # project-local (./.pi/settings.json)
scripts/fork-pi-install.sh --dry-run
```

The script warns when `@tintinweb/pi-subagents` (or its `@gotgenes` fork) is still installed
under `~/.pi/agent/npm`, and prints the `pi remove` command. It does not uninstall it for you.

### Verify

```bash
pi list          # global and project-local sources
```

A root install shows as one entry (the repo path or the git source). The headless check below
reports the extensions and skills that a settings file resolves:

```js
// .probe.mjs, run from the repo root so node resolves node_modules
import { createAgentSessionServices, SettingsManager } from "@earendil-works/pi-coding-agent";

const cwd = process.cwd();
const agentDir = process.env.PI_CODING_AGENT_DIR ?? `${process.env.HOME}/.pi/agent`;
const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
const services = await createAgentSessionServices({ cwd, agentDir, settingsManager });
const ext = services.resourceLoader.getExtensions();
console.log("extensions:", ext.extensions.map((e) => e.resolvedPath ?? e.path));
console.log("errors:", ext.errors.map((e) => `${e.path} → ${e.error?.message}`));
process.exit(ext.errors.length === 0 ? 0 : 1);
```

```bash
PI_OFFLINE=1 node .probe.mjs
```

Expected result: thirteen extensions under `packages/` (or under the clone in
`~/.pi/agent/git/`), and `errors: 0`. To run the check against an isolated settings file, set
`PI_CODING_AGENT_DIR` to a scratch directory. Your real install then stays unchanged.

To check only that each extension entry loads, without a settings file, run this command from
the checkout. It does not start Pi:

```bash
npm run smoke:load    # 13/13 extension entries load
```

### Compaction on a large context model

This is a Pi setting, not a part of this repo. Pi compacts when the free context falls below
`reserveTokens` (default 16384). On a model with a 1M context window, that is at about 984k
tokens. Each turn then sends a very large context. To compact earlier on that model only, add an
override to `~/.pi/agent/settings.json`:

```json
{
  "compaction": {
    "modelOverrides": {
      "<provider>/<model-id>": { "reserveTokens": 800000 }
    }
  }
}
```

With this value, Pi compacts at about 200k tokens on that model, and other models keep the
default. The key is the exact `provider/modelId`. Pi 1.8.0, the pinned version, has
`modelOverrides`. Pi documents it in `docs/compaction.md`.

## Update from an install with the old packages

This repo no longer has `rpiv-pi`, `rpiv-args` and `rpiv-i18n`. If you installed each
package as a separate entry, remove the three old entries. Run `pi list` to see the paths, then run
`pi remove <path>` for each one. A root install needs only `/reload` or a restart.

The commands `/mono-setup` and `/mono-models` are gone. To set the model of a subagent, edit
`~/.config/mono-pi/models.json`. See the
[mono-subagent configuration](./packages/mono-subagent/docs/configuration.md).

The command `/languages` is gone, and all text is in English. `web_search` uses Tavily only: set
`TAVILY_API_KEY`, or run `/web-tools`. A config file from an older version still loads.
