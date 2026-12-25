# @hs1n/mono-bash-guard

Blocks the dangerous operations a model can run in the main session of
[Pi Agent](https://github.com/badlogic/pi-mono): commands that cannot be undone or that reach
outside the project, and file writes outside the project root. The extension adds the rules to
the system prompt and hooks the `tool_call` event, so a call stops before it runs and the model
gets a reason it can act on.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 20-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session. The guard then applies to every session.

## Quick start

After the reload, ask the model to push to `main` or delete a folder outside the project. The
call does not run, and the model reads:

```
The bash guard blocked this call: `git push` to `main` is blocked; the user pushes the protected
branch. If the user wants this, they run it. To turn the guard off, set "enabled": false in
~/.config/mono-bash-guard/config.json. If the user runs this exact command with `!`, the agent
resumes with its output.
```

The model tells you what it tried and why. Run it yourself as `!git push origin main`; when it
finishes, the agent picks up from there. A push of another branch (`git push -u origin feat/x`),
a safe command such as `git status`, or an edit inside the project is not affected.

## What you get

- **Dangerous commands stop before they run.** `git push` to a protected branch (`main`,
  `master` and the remote's default branch unless you set another list), any force push or delete,
  a change of where a remote points, `sudo` and the other privilege commands, `rm` of a path outside the project
  root, a pipe into a shell, a program that runs another command the guard cannot read (`flock`,
  `watch`, `script`, …), and a command the guard cannot parse are blocked.
- **Writes stay inside the project.** An `edit` or `write` path outside the project root, and a
  write into `.git/` by a redirect, `tee`, `cp`, `mv`, `ln`, `dd`, `truncate` or an in-place `sed` /
  `perl`, are blocked. The guard is a deny list, not a sandbox: a script run by an interpreter can
  still write where it likes. A redirect or `tee` may also write the system temp folder and
  `/dev/null`; `edit` and `write` have no such exception.
- **The model knows the rules before it writes.** At the start of each run, the extension adds
  one guideline to the system prompt, so the model plans commands inside the project and avoids a
  blocked call.
- **The model gets a way forward.** Each block reason names what was hit. The model does not retry
  the same action in another form; it tells you what it needs.
- **Run it with `!` and the agent goes on.** When you run a blocked command with `!`, the agent
  resumes with its output, so you do not type "continue". `!!` keeps the output private and does
  not resume.
- **One rule set for the whole session.** The checks come from
  [`@hs1n/mono-guard-rules`](../mono-guard-rules), the same rules that guard a `worker` child in
  [`mono-subagent`](../mono-subagent).
- **The switch is yours.** Set `"enabled": false` in the config file to turn the guard off. A
  change applies to the next tool call without `/reload`.
- **No files to clean up.** The extension writes nothing; it keeps only the blocked commands of
  the current session in memory.

## Configuration

This is optional. Create `~/.config/mono-bash-guard/config.json`. If you set `$XDG_CONFIG_HOME`,
use `$XDG_CONFIG_HOME/mono-bash-guard/config.json`:

```json
{
  "enabled": true,
  "allowBranchPush": true,
  "protectedBranches": ["main", "master"],
  "autoContinue": true
}
```

| Setting | What it does | Default |
| --- | --- | --- |
| `enabled` | `false` turns the guard off: no block and no guideline. | `true` |
| `allowBranchPush` | `false` blocks every `git push`, not only pushes to a protected branch. | `true` |
| `protectedBranches` | Branch patterns a push may not reach (`release/*` works). The remote's default branch is always protected too. | `["main", "master"]` |
| `autoContinue` | `false` leaves the session idle after you run a blocked command with `!`. | `true` |

## Reference

- [`docs/configuration.md`](./docs/configuration.md) — the config file, its keys, what a branch
  push may do, and when a change applies.
- [`docs/architecture.md`](./docs/architecture.md) — hooks, the shared rule library, and known
  limits (`powershell` is not guarded; child sessions use their own guards).

## License

MIT. See [LICENSE](./LICENSE).
