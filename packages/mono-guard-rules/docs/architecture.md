# mono-guard-rules

Library (not published) in `pi-monocoque`. Lockstep version with the rest of the family — never
bump independently. It is **not** a Pi extension: no `pi` field, no line in the root `pi` manifest,
no entry in `scripts/fork-pi-install.sh` `CORE`.

## Responsibility

The pure guard rules shared by the guards that protect a Pi session: the command and path checks
that block operations that cannot be undone or that reach outside the project, plus the edit-guard
checks that block oversized or visibly repeated `edit` / `write` calls. The command/path rules
moved out of `mono-subagent/worker-guard.ts` so that the worker child guard and the main-session
guard in `mono-bash-guard` block with the same rules; the edit checks moved out of
`mono-edit-guard/guard.ts` so that a `worker` child runs the same checks as the main session
(ADR 0001: shared family behaviour lives in library packages).

## Module map
```
index.ts          — barrel re-export of the public interface: checkToolCall,
                    GuardVerdict, matchesOption and FIND_BLOCKED_OPTIONS
bash-guard-config.ts — BashGuardConfig, DEFAULT_BASH_GUARD_CONFIG,
                    STRICT_BASH_GUARD_CONFIG, malformedBashGuardConfigWarning
                    and parseBashGuardConfig: the pure parser of
                    mono-bash-guard/config.json, shared by mono-bash-guard and
                    mono-goal.
rules.ts          — checkToolCall (the entry consumers call), GuardVerdict,
                    matchesOption and FIND_BLOCKED_OPTIONS; the path helpers,
                    checkCommand/checkPath and rule functions are module-private.
edit-guard.ts     — EditGuardLimits, DEFAULT_EDIT_GUARD_LIMITS, parseEditGuardLimits,
                    checkEditInput, checkWriteInput, editNewTexts, writeContent,
                    countLines, longestRepeatedRun and guardGuideline: the pure
                    edit-size and repeated-line checks shared by mono-edit-guard and
                    the worker child guard.
                    Internally one path-policy helper shared by rm, write targets,
                    find and checkPath, one option scanner shared by wrappers,
                    xargs, shells and rm (its helper renders the failure wording),
                    and one nested-command gate shared by every recursive route.
                    `parse` and its tokenizer types are exported from this file
                    only as an internal test seam for the tokenizer tests, never
                    from index.ts.
rules.test.ts     — predicate tests through checkToolCall with temp project fixtures
                    (allowed, git, rm, shells, xargs, find, paths, bypasses)
tokenizer.test.ts — direct `parse` tests only (tokenizer branches)
```

## Interface
`checkToolCall(toolName, input, cwd, options?)` is the one public entry. `options` is
`GuardOptions`: `allowBranchPush: true` lets `git push` through `checkBranchPush` (a named
remote, explicit refspecs, no force or delete, not relocated with `-C` / `--git-dir` /
`--work-tree`, no protected destination); absent, every push is denied. `protectedBranches`
(default `DEFAULT_PROTECTED_BRANCHES`, `["main", "master"]`) holds `*` patterns compiled to
whole-name, case-insensitive regexes. The remote's default branch, read from
`refs/remotes/<remote>/HEAD` in the common git folder (a worktree `.git` file is followed through
`commondir`), is protected on top of the list. The policy rides in the shell state, so nested
commands (`sh -c`, `$(…)`) see it.

The push-target rules hold with or without the option: `git remote add` / `set-url` / `rename` /
`set-head`, `symbolic-ref` / `update-ref` of a `refs/remotes/` ref (or `--stdin`), and a config
write or `-c` of `remote.<name>.url` / `pushurl` / `push` or `url.<base>.*`
(`PUSH_TARGET_GIT_CONFIG_KEY`, kept apart from `RISKY_GIT_CONFIG_KEY` because its reason differs).
Reading the remote HEAD is the module's only file read besides path resolution; it stays Node
built-ins and fails to "no default branch known". It resolves the project root
from `cwd` (`resolveReal(cwd, ".")` then `findProjectRoot`). A root without `.git` at or above
the home folder is no project (see Rules), and every path check then denies. For `bash` it reads
`input.command` and runs `checkCommand`; for `edit` or `write` it reads `input.path` and runs
`checkPath`; for any other tool name it returns `{ ok: true }`. A guarded tool whose argument
is missing or not a string is denied, never thrown. `input` is a plain object type
(`{ readonly command?: unknown; readonly path?: unknown }`), so the package imports no Pi
types.

`GuardVerdict` is `{ ok: true } | { ok: false; reason: string }`.

`matchesOption(arg, option)` matches an exact option or `option=value`, a GNU long-option
prefix (`--out` for `--output`), and a short-option cluster (`-no`, `-ofile` for `-o`). The
read-only bash guard's allowlist and these deny-list rules share it.

`FIND_BLOCKED_OPTIONS` is the ordered list of `find` options both guards block (`-delete`,
`-exec`, `-execdir`, `-ok`, `-okdir`, `-fprint`, `-fprint0`, `-fprintf`, `-fls`). The deny-list
checks for exec and destructive options are derived from it, and the read-only bash guard uses
the same list as its `find` blocked options.

The edit-guard exports are `checkEditInput(input, limits?)`, `checkWriteInput(input, limits?)`,
`guardGuideline(limits?)`, `parseEditGuardLimits(raw)` and their pure helpers (`editNewTexts`,
`writeContent`, `countLines`, `longestRepeatedRun`). `DEFAULT_EDIT_GUARD_LIMITS` holds the defaults;
each extension owns only the JSON file load (`mono-edit-guard/config.ts` and
`mono-subagent/edit-guard-limits.ts` both read `mono-edit-guard/config.json` and call the shared
parser), so the keys and fallbacks have one home.

`parseBashGuardConfig(raw)` parses the bash guard config: `enabled`, `allowBranchPush`,
`protectedBranches` and `autoContinue`. A key of the wrong type falls back to
`DEFAULT_BASH_GUARD_CONFIG`. A branch list with one bad entry falls back as a whole. `undefined`
(no file) gives the defaults. A value that is not an object gives `STRICT_BASH_GUARD_CONFIG`: the
defaults with `allowBranchPush: false`. The extension loads the file. When the file exists but does
not parse, the extension does not call the parser. It uses `STRICT_BASH_GUARD_CONFIG` and prints
`malformedBashGuardConfigWarning(path)` once on stderr. Thus no push is allowed until the user
fixes the file. `mono-bash-guard/config.ts` and `mono-goal/config.ts` both read
`mono-bash-guard/config.json` and call this parser.

## Consumers
- **`@hs1n/mono-subagent`** — `worker-guard.ts` imports `checkToolCall` (without `GuardOptions`, so a worker cannot push), `checkEditInput`, `checkWriteInput` and `guardGuideline`; `bash-guard.ts` imports `matchesOption` and `FIND_BLOCKED_OPTIONS` for the read-only allowlist.
- **`@hs1n/mono-bash-guard`** — `index.ts` imports `checkToolCall` and passes `allowBranchPush` from its config.
- **`@hs1n/mono-edit-guard`** — `guard.ts` re-exports the edit-guard checks; `index.ts` and `config.ts` use them.
- **`@hs1n/mono-goal`** — `commands.ts` calls `checkToolCall("bash", …)` before it runs a command criterion. `config.ts` parses the bash guard config with `parseBashGuardConfig` and passes `allowBranchPush` and `protectedBranches`. It ignores `enabled`: the rules always apply to a goal command.
- **`@hs1n/mono-bash-guard`** also parses its config with `parseBashGuardConfig` (`config.ts`).

## Rules
- **A deny list.** A command that matches no rule runs. A command the guard cannot parse is
  blocked: the default for doubt is deny. `checkPath` denies a path outside `root` and a path
  inside `.git/`, with no temp exception. Only the shell write targets (`checkWriteTarget` through
  `isSafeWriteTarget`) allow the `/dev/…` stream names and the scratch folders: the system temp
  folder, `/tmp` and `/private/tmp` (`tempRoots`). On macOS `tmpdir()` is `/var/folders/…/T`,
  but models write to `/tmp` by habit. The two rules
  are deliberately separate: a temp folder is a supported scratch target for a redirect or `tee`,
  and `edit`/`write` stay inside the project. Do not widen `checkPath` to temp — `test/setup.ts`
  puts `HOME` under the system temp folder, so an `edit` or `write` anywhere in temp would make
  `~/.bashrc` and every fixture path writable.
- **`rm` in a scratch folder.** `isTempRmTarget` lets `rm` remove an absolute path strictly
  inside a scratch folder, after symlinks and with no `..`. It denies the scratch folder itself
  and a glob right under it (`rm -rf /tmp/*`). The home folder and the project root are never
  scratch, even when they live in one, as in the tests.
- **Parse as bash does.** `joinLineContinuations` removes every backslash-newline outside single
  quotes before parsing (bash does this inside double quotes too), so `git pu\⏎sh` is `git push`.
  A `#` that starts a word starts a comment even after other words: `echo #<<EOF` is `echo`, not
  a heredoc that would hide the next line.
- **Every way to `git push` is a push.** A `git-<sub>` command (a git-core binary, by name or full
  path) is checked as `git <sub>`; `git send-pack`, `git http-push` and `git subtree push` are
  denied like `git push` without the option. `COMMAND_RUNNERS` (`flock`, `watch`, `script`,
  `unbuffer`, `chroot`, `systemd-run`, …) run a command the guard does not read, so they are
  denied; the `WRAPPERS` it can read through stay allowed.
- **`.git/` is protected from file writers too.** `cp` / `install` / `ln` / `rsync` (their
  destination), `mv`, `truncate`, `dd of=` and `sed` / `perl` / `ruby -i` are denied a target in
  `.git/`, since a written `.git/config` can set a push refspec. Other destinations are not
  checked: the deny list has no rule for them. The `.git` segment matches in any letter case
  (`.GIT/config` on macOS and Windows is `.git/config`). An `edit` / `write` path given as a
  `file://` URL is checked as the path it names, as Pi writes there.
- **Not covered:** a program that writes files in its own way (an interpreter, an editor, a
  build tool) can still write `.git/config` or a guard's config file. The guard is a deny list
  for the shapes an agent commonly uses, not a sandbox.
- **No Pi import, no config load, no state.** The module imports only Node built-ins. It does not
  know how a guard words its block reason or where a guard's config lives; each extension owns
  that. It parses a config object that the extension loaded (`parseEditGuardLimits`,
  `parseBashGuardConfig`), but it never reads a file for it.
  There is no module-level singleton and no `globalThis` cache, so `test/setup.ts` needs no reset.
- **Paths resolve through symlinks component by component**, so `link/../x` cannot collapse
  lexically out of the root. `findProjectRoot` walks up to the nearest `.git` folder, else `cwd`.
- **HOME without `.git` is no project.** When the root has no `.git` and it is the home folder or
  a folder above it (`/`, `/Users`), `isNoProject` is true. Then `checkPathPolicy` denies each path
  after the safe write targets: `rm`, a redirect or `tee` file, a `find` start path, and an
  `edit` / `write` path. The compare uses realpaths, so a symlink to HOME is HOME. The reason:
  with the cwd as root, each file of the user is "inside the project", so `rm -r ~/Documents`
  passed. We chose this rule because it is one check at the one place where every "inside the
  root" allowance is made. A narrower rule, such as recursive `rm` only, still lets a redirect or
  an `edit` overwrite `~/.zshrc`. A non-git folder below HOME is still its own project, and a
  repository is not changed. Know the limits:
  - From HOME, `cd proj && rm -rf build` and `find .` are blocked too, because the root does not
    move with `cd`. Start Pi in the project folder.
  - A HOME that has its own `.git` (a dotfiles repository) is a project, so `rm -r ~/Documents`
    passes there.
  - The rules that do not use the root are not changed: `cp` / `mv` destinations outside `.git/`
    have no rule, and the git rules stay the same.
- **Changing a rule changes both guards.** Update `rules.test.ts` with the rule, and check whether
  either guard's docs or guideline text claims the old behaviour.
- **Nesting has one gate.** `checkNested` owns the depth increment, the bound check and the
  subshell state copy; every recursive route (`$(…)`/groups, shell `-c`, stdin scripts, `eval`,
  `busybox`, `xargs`, `find -exec`) crosses it. A foreground `eval` shares the shell's `cwd`; a
  background `eval` gets its own copy.
- **No dependencies.** Do not add one for a guard rule; Node built-ins only. A Pi type or a config
  helper belongs in the extension, not here.
- **Keep the internal seams internal.** One path-policy helper, one option scanner and one
  nested-command gate hold the shared grammar in `rules.ts`. The path helpers, `checkCommand`,
  `checkPath` and the other rule functions are module-private; tests go through `checkToolCall`.
  Only `parse` and its tokenizer types stay exported from `rules.ts` for `tokenizer.test.ts`;
  never re-export them from `index.ts`.
