# Worker safety

A `worker` can edit files and run any command. Two controls limit what it does: a confirmation
dialog before it starts, and an inline guard extension inside its child session.

## Confirmation

With `confirmWorker` set to `"ask"` (the default), the TUI shows
`Start a worker subagent: <description>?` with the task and three answers: **Yes**,
**Yes, for this session** and **No**.

- **Yes** starts this worker.
- **Yes, for this session** starts this worker and every later worker without a question until the
  session ends (`/new`, `/resume` or a restart asks again). It also closes the other open worker
  dialogs, and their workers start.
- **No** or Esc is an error result; no child starts.
- A call aborted while the dialog is open returns an aborted result.
- Without an interactive TUI (`pi -p`, json, RPC), `"ask"` is an error result, never a silent
  allow. Set `"confirmWorker": "allow"` for unattended runs.

The dialog runs before the worker limiter, so you answer at dispatch time.

## Worker guard

`workerGuard: true` (the default) loads `worker-guard.ts` as an inline extension in each worker
child. It blocks a call before it runs. It is a deny list: a command that matches no rule runs.

Blocked:

- **Git**: `git push`; `git reset --hard`; `git clean -f` / `--force`; `git checkout -f`; checkout
  or restore of the whole tree (`.`, `:/`, `*`, `./*`) or of a glob pathspec (`src/*`); a `git -c` /
  `--config-env` option whose key can run a program (`alias.*`, `include.*`, `core.hooksPath`,
  `core.pager`, `diff.external`, `filter.*`, `credential.*` and similar); a blocking `git config`
  write of such a key, or with `--global`, `--system`, `--file` or `-C`/`--git-dir`/`--work-tree`;
  an unknown git global option (including `-p`/`--paginate`). Global options such as `-C dir` are
  skipped first, so `git -C x push` is still a push.
- **Privilege commands**: `sudo`, `sudoedit`, `doas`, `su`, `pkexec`, `run0`.
- **`rm`**: a path outside the project root, `/`, `~`, the project root (recursive), or `.git/`,
  any unreadable option or path, and a recursive `rm` with `..`, or a bare `*` at the root.
- **Pipes and shells**: a pipe into a shell (`curl … | sh`), a compound command (`(` / `{` / `if`
  …), `eval` or `source`; a shell or `source` that reads stdin (`-`, `/dev/stdin`,
  `/dev/fd/<n>`, `/proc/self/fd/<n>`); a shell or `source` with a process substitution
  (`bash <(curl …)`); `eval` or `sh -c` with a script the guard cannot read; a shell script path the
  guard cannot read.
- **Writes**: a redirect or `tee` outside the project (`/dev/null`, `/dev/stdout`,
  `/dev/stderr`, `/dev/tty`, `/dev/fd/<n>` and the system temp folder are allowed); an `edit` or
  `write` path outside the project root; any write into `.git/`.
- **`xargs`**: when its target is `rm`, `git`, a shell, a privilege command or `eval` (their
  arguments come from input the guard cannot see), when its target the rules block (`tee` outside the
  project, `find / -delete`), or when an option cannot be read.
- **`find`**: a start path outside the project, a path in `.git/`, `-delete`, `-fprint`, `-fprint0`,
  `-fprintf` or `-fls`, and a `-exec` / `-execdir` / `-ok` / `-okdir` action whose command the
  rules block.
- **Wrappers**: `env`, `nice`, `ionice`, `stdbuf`, `timeout`, `time`, `setsid`, `command`, `exec`,
  `builtin`, `nohup` and `busybox` are looked through; an option the guard cannot read is blocked,
  and so is a `busybox` option such as `--install`.
- **Environment**: an assignment such as `BASH_ENV=…`, `PATH=…`, `GIT_CONFIG_*`, `GIT_SSH_COMMAND`
  is blocked, as are `export`/`declare` of those names.

The guard also checks commands inside `$(…)`, backticks, `( … )`, `sh -c '…'`, `eval '…'` and a
heredoc fed to a shell. It follows `cd`, except inside a pipe member or a background job, where
`cd` runs in a subshell and the guard drops the tracked folder. Paths resolve through symlinks.
`$'…'` strings are decoded the way bash does. `{a,b}` brace expansion marks the word unreadable, so
`{rm,-rf} /` is blocked. A command that the guard cannot parse is blocked (for example
`case … esac` or a function definition). The project root is the nearest folder at or above the
child's `cwd` that has `.git`.

The guard is a safety net, not a sandbox. It reads the command line only, so it does not see what a
program does: `python3 -c '…git push…'`, a project script, `mv` / `cp` / `curl -o` to a path
outside the project, or a `git diff --output=…` write still run.

To turn the guard off, set `"workerGuard": false` in `models.json`.

## Scout bash guard

`scout` keeps `bash` for read-only history and inspection. A second inline guard,
`bash-guard.ts`, uses a deny-by-default allowlist:

- Allowed commands include `git log`, `git show`, `git diff` and other read-only git subcommands,
  plus `ls`, `cat`, `grep`, `rg`, `find`, `head`, `tail`, `wc`, `sort`, `diff` and a few more.
- Redirection, background jobs, command substitution, variable expansion (`$VAR`, `$'…'`) and a
  variable assignment before a command are blocked, except the harmless `>&1` / `>&2` and writes
  to `/dev/null`. `#` comments are respected, and quotes hide operators.
- Options that write or run a program are blocked: `find -delete`, `find -exec`, `sort -o`,
  `git diff --output`, `rg --pre`, `file -C` and similar, including GNU long-option abbreviations.
- Test runners, linters and build tools are not on the allowlist: they run project code, which can
  write files. Use `worker` to run tests.
