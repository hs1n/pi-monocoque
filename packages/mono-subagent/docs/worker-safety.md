# Worker safety

A `worker` can edit files and run any command. Two controls limit what it does: an optional
confirmation dialog before it starts, and an inline guard extension inside its child session.

The same confirmation dialog is available for `scout` and `reviewer`, but neither profile can
write, so their guard is the main limit.

## Confirmation

Every profile starts without a question by default (models.json `confirm`, default `"allow"`). To
opt a profile in, set `confirm.<profile>` to `"ask"` (see [configuration.md](configuration.md)):

```json
{ "confirm": { "worker": "ask" } }
```

With `"ask"`, the TUI shows `Start a <profile> subagent: <description>?` with the task and three
answers: **Yes**, **Yes, for this session** and **No**.

- **Yes** starts this child.
- **Yes, for this session** starts this child and every later child of that profile without a
  question until the session ends. It also closes the other open dialogs of that profile, and
  their children start. The answer applies to that one profile: a session answer for a worker does
  not silence an asking scout, or the other way round. It is saved as a session entry
  (`mono-subagent-approval`), so `/reload`, `/compact`, a `/tree` jump or a `/resume` of that
  session restores it instead of asking again. A new session asks again.
- **No** or Esc is an error result; no child starts.
- A call aborted while the dialog is open returns an aborted result.
- Without an interactive TUI (`pi -p`, json, RPC), `"ask"` is an error result, never a silent
  allow. Set that profile to `"allow"` for unattended runs.

The dialog runs before the profile's limiter, so you answer at dispatch time.

## Worker guard

`workerGuard: true` (the default) loads `worker-guard.ts` as an inline extension in each worker
child. It blocks a call before it runs. It is a deny list: a command that matches no rule runs.
The rules live in `@hs1n/mono-guard-rules`; `mono-bash-guard` uses the same rules on the main
session.

Blocked:

- **Git**: `git push`; `git reset --hard`; `git clean -f` / `--force`; `git checkout -f`; checkout
  or restore of the whole tree (`.`, `:/`, `*`, `./*`) or of a glob pathspec (`src/*`, quoted or
  not); a `git -c` / `--config-env` option whose key can run a program (`alias.*`, `include.*`,
  `core.hooksPath`, `core.pager`, `diff.external`, `difftool.*`, `pager.*`, `filter.*`,
  `credential.*` and similar); a blocking `git config` write of such a key, a `--rename-section`,
  or a write with `--global`, `--system`, `--file` (long-option abbreviations included) or
  `-C`/`--git-dir`/`--work-tree`; a change of where a push goes (`git remote add` / `set-url` /
  `rename` / `set-head`, `symbolic-ref` / `update-ref` of `refs/remotes/…`, a config write or
  `-c` of `remote.<name>.url` / `pushurl` / `push` or `url.<base>.*`); an unknown git global
  option (including `-p`/`--paginate`).
  Global options such as `-C dir` are skipped first, so `git -C x push` is still a push.
- **Privilege commands**: `sudo`, `sudoedit`, `doas`, `su`, `pkexec`, `run0`.
- **`rm`**: a path outside the project root, `/`, `~`, the project root (recursive), or `.git/`, a
  glob that can match `.git` (`rm -rf .git*`, `rm -rf .[!x]it`), any unreadable option or path, and a recursive `rm`
  with `..`, or a bare `*` at the root. A path strictly inside a scratch folder (`/tmp`,
  `/private/tmp` or the system temp folder) is allowed; the folder itself, a glob right under it
  and a symlink that leads out are not. This rule is in `@hs1n/mono-guard-rules`.
- **Pipes and shells**: a pipe into a shell (`curl … | sh`, `curl … | ash`), a compound command
  (`(` / `{` / `if` …), `eval` or `source`; a shell or `source` that reads stdin (`-`,
  `/dev/stdin`, `/dev/fd/<n>`, `/proc/self/fd/<n>`, also written as `/tmp/../dev/stdin`); a shell
  or `source` with a process substitution (`bash <(curl …)`); `eval` or `sh -c` with a script the
  guard cannot read (`sh -c -- '…'` is read too); a shell script path the guard cannot read.
- **Writes**: a redirect or `tee` outside the project (`/dev/null`, `/dev/stdout`,
  `/dev/stderr`, `/dev/tty`, `/dev/fd/<n>`, the system temp folder, `/tmp` and `/private/tmp` are allowed); an `edit` or
  `write` path outside the project root (no temp exception); any write into `.git/`.
- **`xargs`**: when its target is `rm`, `git`, a shell, a privilege command or `eval` (their
  arguments come from input the guard cannot see), when its target the rules block (`tee` outside the
  project, `find / -delete`), or when an option cannot be read. Options with an optional value
  (`--eof`, `--replace`, `--max-lines`) take it only as `--opt=value`, as GNU `xargs` does.
- **`find`**: a start path outside the project (leading `-O<level>` is skipped), a path in `.git/`,
  `-files0-from`, `-delete`, `-fprint`, `-fprint0`, `-fprintf` or `-fls`, and a `-exec` / `-execdir`
  / `-ok` / `-okdir` action whose command the rules block.
- **Wrappers**: `env`, `nice`, `ionice`, `stdbuf`, `timeout`, `time`, `setsid`, `command`, `exec`,
  `builtin`, `nohup` and `busybox` are looked through; an option the guard cannot read is blocked,
  and so is a `busybox` option such as `--install`.
- **Environment**: an assignment such as `BASH_ENV=…`, `PATH=…`, `HOME=…`, `XDG_CONFIG_HOME=…`,
  `GIT_CONFIG_*`, `GIT_DIR`, `GIT_WORK_TREE`, `GIT_SSH_COMMAND` or an exported shell function
  (`BASH_FUNC_…=`, including through `env`) is blocked, as is `export`/`declare` of those names,
  with or without `=`.

The guard also checks commands inside `$(…)`, backticks, `( … )`, `sh -c '…'`, `eval '…'` and a
heredoc fed to a shell. It follows `cd`, except inside a pipe member or a background job, where
`cd` and `eval` run in a subshell and the guard drops or isolates the tracked folder; `pushd +N`
and `cd -` lose it. Paths resolve through symlinks component by component, so `link/../x` follows
`link` before `..`. A quoted `~user` prefix is a literal path, not a home folder; an unquoted
`~user` prefix is denied because the guard cannot resolve it. `$'…'` strings are decoded the
way bash does. `{a,b}` brace expansion marks the word unreadable, so `{rm,-rf} /` is blocked. A
command that the guard cannot parse is blocked (for example `case … esac` or a function
definition). The project root is the nearest folder at or above the child's `cwd` that has `.git`,
else the `cwd`. A `cwd` without `.git` that is the home folder or a folder above it (`/` too) is
no project: the guard then blocks each `rm`, redirect, `find` start path and `edit` / `write`
path, except `/dev/null` and the other safe write targets.

The guard is a safety net, not a sandbox. It reads the command line only, so it does not see what a
program does: `python3 -c '…git push…'`, a project script, `mv` / `cp` / `curl -o` to a path
outside the project, or a `git diff --output=…` write still run.

**Edit-size and repeated-line checks apply in the worker child too.** The worker guard uses the
same shared checks from `@hs1n/mono-guard-rules` as `mono-edit-guard` and reads the same limits
from `~/.config/mono-edit-guard/config.json` (read fresh on each call; the child system prompt
gets the current-limit guideline). An oversized or visibly repeated `edit` / `write` call is
blocked by the same exact reason text.

To turn the guard off, set `"workerGuard": false` in `models.json`.

## Scout and reviewer bash guard

`scout` and `reviewer` keep `bash` for read-only history and inspection. A second inline guard,
`bash-guard.ts`, uses a deny-by-default allowlist:

- Allowed commands include `git log`, `git show`, `git diff` and other read-only git subcommands,
  plus `ls`, `cat`, `grep`, `rg`, `find`, `head`, `tail`, `wc`, `sort`, `diff` and a few more.
- Redirection, background jobs, command substitution, variable expansion (`$VAR`, `$'…'`) and a
  variable assignment before a command are blocked, except the harmless `>&1` / `>&2` and writes
  to `/dev/null`. `#` comments are respected, and quotes hide operators.
- Options that write or run a program are blocked: `find -delete`, `find -exec`, `sort -o`,
  `git diff --output`, `git cat-file --filters`, `--textconv`, `rg --pre`, `file -C` and similar,
  including GNU long-option abbreviations. `--output`, `--ext-diff` and `--textconv` are blocked
  for every read-only git subcommand (`git shortlog`, `rev-list` and `blame` take `--output` too).
- Option matching and the `find` blocked-option list are shared with `@hs1n/mono-guard-rules`;
  tokenizing stays separate ([ADR-0014](../../../docs/adr/0014-the-read-only-tokenizer-stays-separate.md))
  because the allowlist rejects expansions and redirects outright, while the deny-list parser
  decodes quotes, escapes and ANSI-C strings, marks expansions dynamic with placeholders, and
  records redirects, heredocs, process substitutions and nested scripts as data.
- The environment holds API keys, so no allowed command may print it. `env`, `printenv`, `set`,
  `export`, `awk`, `ps`, `node` and `git var` are not on the allowlist. A jq word with `env` or
  `$ENV` as a name is blocked (`jq -n env`, `jq '$ENV.X'`, `"\(env)"`, `null//env`); `.env`,
  `.config.env`, `."env"` and `$env` are kept. `jq -f` / `--from-file` (a program the guard cannot
  read) and an unquoted brace in a jq command are blocked too. A false positive such as
  `{env: 1}` or a path `x/env/y.json` is blocked; pipe the file in with `cat` instead.
- Test runners, linters and build tools are not on the allowlist: they run project code, which can
  write files. Use `worker` to run tests.

### Secret paths

The same guard denies reads of well-known secret paths. The list is `SECRET_PATH_RULES` in
`secret-paths.ts`:

- below the home folder: `~/.ssh/`, `~/.aws/`, `~/.gnupg/`, `~/.config/gh/`, `~/.netrc`,
  `~/.pi/agent/auth.json`, `~/.docker/config.json` and `~/.kube/config`;
- in any folder: `.env` and `.env.*` (but not `.env.example` or `.env.sample`), `*.pem`, `*.key`,
  `id_rsa*` and `id_ed25519*`;
- the environment of a process: `/proc/<pid>/environ`, `/proc/self/environ` and each other
  `/proc/…/environ`.

The check applies to each path argument of an allowed `bash` command, and to the `path` of the Pi
`read`, `grep`, `find` and `ls` tools (and to the `glob` of `grep`). The guard resolves `~`, the `@`
prefix, `file://` and a relative path against the child's `cwd`. It follows each `cd` and
`git -C`, expands braces and globs the way bash does, and checks the real path of a symlink. The
match ignores case. `$HOME` stays blocked, as every expansion is. The first operand of `grep`,
`rg`, `git grep` and `jq` is a pattern, so `grep -rn .env src` runs; each later operand is a path,
also after an option such as `git grep -n`. The value after `=` of a git long option is checked too
(`git blame --contents=<file>`), except for the search text, filters and ref globs of `--grep`,
`--author`, `--committer`, `--exclude`, `--branches`, `--tags`, `--remotes` and `--glob`. A short
option has no `=` form, so `git log -S=.env` is search text. An attached `git blame -S<file>` and
the file after the colon of `git log -L<range>:<file>` are checked. `find` checks
only its start paths, so `find . -name .env` runs. A blocked call names the path and tells the child not to try
another way.

This is a deny list, not a boundary. It stops a direct read of a listed path only. A recursive
`grep -r` or `rg` over a parent folder (the home folder, or a project that has a `.env`) still
reads the files below it (`grep -r KEY /proc/self` reads `environ`), a `grep` `glob` is checked by
its last part only, a jq module loaded by `import` / `include` or from `~/.jq` is not read, and a secret at a path
that is not on the list has no protection. The `worker` profile does not have this check.

## Words that bash rewrites

The read-only guard reads a command before bash expands it. So it denies each form that bash can
turn into a new command, option or file after the check:

- an unquoted `(` or `)`: a subshell or a function definition;
- an unquoted `{`, except a standalone `{}` word: brace expansion;
- an unquoted `*`, `?` or `[` at the start of a word: a glob can match a file named like an option.
  Write `./*` instead;
- a CR, VT, FF or NBSP byte next to a redirect: bash does not treat them as blanks.

The allowlist also denies two options that do not stop or that write: `tail -f`, `-F`,
`--follow` and the BSD form `tail +<n>f` wait for more data forever, and `tree -R` writes a
`00Tree.html` file into each folder.
