# Configuration

The guard reads `~/.config/mono-bash-guard/config.json` on each call. If you set
`$XDG_CONFIG_HOME`, use `$XDG_CONFIG_HOME/mono-bash-guard/config.json`.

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
| `enabled` | `false` turns the guard off: no `bash`, `edit` or `write` call is blocked, and the system prompt gets no guideline. | `true` |
| `allowBranchPush` | `true` lets the model run `git push <remote> <branch>` when no destination is a protected branch. `false` blocks every `git push`. | `true` |
| `protectedBranches` | Branch patterns a push may not reach. `*` matches any run of characters, `/` included (`release/*` covers `release/1.2` and `release/a/b`); case is ignored. The list replaces the default. The remote's default branch is always protected as well. | `["main", "master"]` |
| `autoContinue` | `true` resumes the agent after you run a blocked command with `!`. `false` leaves the session idle after the command. | `true` |

`enabled`, `allowBranchPush` and `autoContinue` must be JSON booleans. `protectedBranches` must be
an array of non-empty strings; one bad entry drops the whole list back to the default, so a typo
never leaves `main` unprotected. A missing file or a value of the wrong type falls back to the
default. A file that is not valid JSON, or not a JSON object, gives the strict value. Then the
guard stays on, `allowBranchPush` is `false` and the default branches are protected. The guard
prints one warning that names the file. Every push stays blocked until you fix the file. `[]` is
valid: then only the remote's default branch is protected.

### The remote's default branch

On top of `protectedBranches`, a push may not reach the default branch of the remote it names, as
the clone recorded it in `refs/remotes/<remote>/HEAD` (a worktree's `.git` file is followed to
the common git folder). A repo whose default branch is `trunk` is covered without any config. If
that ref is missing — a remote added with `git remote add` and only fetched, for example — the
list alone applies; run `git remote set-head <remote> --auto` yourself to record it. The guard
blocks the model from moving that ref (`git remote set-head`, `git symbolic-ref` / `git
update-ref` of `refs/remotes/…`).

### What `allowBranchPush` still blocks

A push must name the remote and the branch, as in `git push -u origin feat/x` or
`git push origin HEAD:feat/x`. These stay blocked:

- a protected destination, in any form (`main`, `refs/heads/main`, `HEAD:main`, `heads/main`);
- a push with no refspec (`git push`, `git push origin`): git picks the branch from config;
- `HEAD` or `@` without `:<branch>`;
- force (`--force`, `-f`, `--force-with-lease`, a `+` refspec) and delete (`--delete`, `:branch`);
- `--all`, `--mirror`, `--tags`, a pattern refspec, a non-branch ref such as `refs/tags/v1`;
- a push run with `-C`, `--git-dir` or `--work-tree`: the guard cannot read that repository's
  default branch;
- a remote given as a URL or path, and any option outside `-u`, `-v`, `-q`, `-n`,
  `--set-upstream`, `--verbose`, `--quiet`, `--dry-run`, `--progress`, `--no-progress`,
  `--porcelain`, `--atomic` and `-o` / `--push-option` (abbreviations included).

A push of an allowed branch must also go where the remote already points. The guard blocks a
change of that target for every consumer, `worker` children included: `git remote add` /
`set-url` / `rename` / `set-head`, and a `git config` or `git -c` write of `remote.<name>.url`,
`remote.<name>.pushurl`, `remote.<name>.push` or `url.<base>.insteadOf` / `pushInsteadOf`.
Add or change a remote yourself.

The `worker` child guard of `mono-subagent` does not read this file: a worker never pushes.

### How `autoContinue` matches

When the guard blocks a `bash` call, it remembers the command for this session. When you run the
same command with `!` (whitespace is collapsed before the match), the extension waits until Pi
records the output, then asks for a new turn with a short message that names the command and its
exit code. The turn starts when the agent is idle and no message is pending. If you type a prompt
first, that resume is dropped. Each block resumes once. `!!` keeps the output out of the model's context, so it never
resumes; neither does a command that was not blocked, nor a `!` command run while the agent is
working (Pi already gives that output to the running turn).

A change applies to the next tool call (or `!` command) without `/reload`. The guideline in the system prompt is
read at the start of each run, so turn the guard off before you start a run that needs a blocked
command.
