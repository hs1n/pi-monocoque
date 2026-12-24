# Configuration

The guard reads `~/.config/mono-bash-guard/config.json` on each call. If you set
`$XDG_CONFIG_HOME`, use `$XDG_CONFIG_HOME/mono-bash-guard/config.json`.

```json
{
  "enabled": true,
  "allowBranchPush": true,
  "autoContinue": true
}
```

| Setting | What it does | Default |
| --- | --- | --- |
| `enabled` | `false` turns the guard off: no `bash`, `edit` or `write` call is blocked, and the system prompt gets no guideline. | `true` |
| `allowBranchPush` | `true` lets the model run `git push <remote> <branch>` when every destination is a branch other than `main` / `master`. `false` blocks every `git push`. | `true` |
| `autoContinue` | `true` resumes the agent after you run a blocked command with `!`. `false` leaves the session idle after the command. | `true` |

Each key must be a JSON boolean. A missing file, a malformed file, or any other value falls back
to the default.

### What `allowBranchPush` still blocks

A push must name the remote and the branch, as in `git push -u origin feat/x` or
`git push origin HEAD:feat/x`. These stay blocked:

- a destination of `main` or `master`, in any form (`main`, `refs/heads/main`, `HEAD:main`);
- a push with no refspec (`git push`, `git push origin`): git picks the branch from config;
- `HEAD` or `@` without `:<branch>`;
- force (`--force`, `-f`, `--force-with-lease`, a `+` refspec) and delete (`--delete`, `:branch`);
- `--all`, `--mirror`, `--tags`, a pattern refspec, a non-branch ref such as `refs/tags/v1`;
- a remote given as a URL or path, and any option outside `-u`, `-v`, `-q`, `-n`,
  `--set-upstream`, `--verbose`, `--quiet`, `--dry-run`, `--progress`, `--no-progress`,
  `--porcelain`, `--atomic` and `-o` / `--push-option` (abbreviations included).

The `worker` child guard of `mono-subagent` does not read this file: a worker never pushes.

### How `autoContinue` matches

When the guard blocks a `bash` call, it remembers the command for this session. When you run the
same command with `!` (whitespace is collapsed before the match), the extension waits until Pi
records the output, then starts a new turn with a short message that names the command and its
exit code. Each block resumes once. `!!` keeps the output out of the model's context, so it never
resumes; neither does a command that was not blocked, nor a `!` command run while the agent is
working (Pi already gives that output to the running turn).

A change applies to the next tool call (or `!` command) without `/reload`. The guideline in the system prompt is
read at the start of each run, so turn the guard off before you start a run that needs a blocked
command.
