# Changelog

All notable changes to `@hs1n/mono-guard-rules` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `parseBashGuardConfig(raw)`, `BashGuardConfig` and `DEFAULT_BASH_GUARD_CONFIG`: the pure parser of `mono-bash-guard/config.json`, moved from `mono-bash-guard`. `mono-goal` uses it too, so both read the file the same way.
- `checkToolCall` takes an optional fourth argument, `GuardOptions`. With `allowBranchPush: true`, `git push <remote> <branch>…` runs when every destination is a branch other than `main` / `master`; a push with no refspec, `HEAD` without a destination, force, delete, `--all` / `--mirror` / `--tags`, a pattern refspec, a URL or path remote, or an option outside a small allowlist is still blocked. Without the option, every `git push` is blocked as before, so the `worker` child guard is unchanged.
- `GuardOptions.protectedBranches` and `DEFAULT_PROTECTED_BRANCHES` (`["main", "master"]`): `*` patterns, case-insensitive. The remote's default branch from `refs/remotes/<remote>/HEAD` is protected on top of the list, worktrees included. A push with `-C` / `--git-dir` / `--work-tree` is blocked, since that repository's default branch is unknown.
- A change of where a push goes is blocked for every consumer: `git remote add` / `set-url` / `rename` / `set-head`, `git symbolic-ref` / `update-ref` of `refs/remotes/…`, and a `git config` write or `git -c` of `remote.<name>.url` / `pushurl` / `push` or `url.<base>.*` (`insteadOf` rewrites). Without this, a model allowed to push a branch could first point `origin` at another repository.

- The edit-guard checks moved here from `mono-edit-guard/guard.ts`: `checkEditInput`, `checkWriteInput`, `guardGuideline`, `parseEditGuardLimits`, their pure helpers and `DEFAULT_EDIT_GUARD_LIMITS`. `mono-edit-guard` and the `worker` child guard in `mono-subagent` now share them and parse the same config keys.
- **Shared option matcher and `find` list for the read-only allowlist.** `index.ts` now exports `matchesOption` (exact, `option=value`, GNU long-option prefix, short-option cluster) and `FIND_BLOCKED_OPTIONS` (the ordered `find` options both guards block). The deny-list rules derive their `find` exec and destructive checks from the shared list, and `mono-subagent`'s `scout`/`reviewer` bash guard uses both instead of its own copies.
- **First release.** The pure command and path checks moved out of `mono-subagent/worker-guard.ts` into a library package, so `mono-subagent` and `mono-bash-guard` share one rule set. A subagent child guard and the main-session guard block with the same rules. Only the main-session guard can allow a branch push (`GuardOptions.allowBranchPush`).

### Changed

- **A config that is not an object gives the strict value.** `parseBashGuardConfig` returns the new `STRICT_BASH_GUARD_CONFIG` for such a value: the defaults with `allowBranchPush: false`. `undefined` (no file) still gives `DEFAULT_BASH_GUARD_CONFIG`. `malformedBashGuardConfigWarning(path)` gives the one stderr warning that both callers print for a file that does not parse.
- **Internal helpers are module-private and tests cross `checkToolCall`.** `resolveReal`, `isInside`, `findProjectRoot`, `checkCommand` and `checkPath` are no longer exported from `rules.ts`; `rules.test.ts` drives every rule through the public entry with temp project fixtures. Only the tokenizer test seam (`parse` and its types) remains exported from the module, never from `index.ts`.
- **Option-scan diagnosis lives with the scanner.** `diagnoseOptionScan` renders every failed scan from the caller's subject (`env`, `xargs`, `rm`, shell); the four callers no longer keep drift-prone switches over the error kinds.
- **Single entry point and smaller public surface.** `checkToolCall(toolName, input, cwd, options?)` is the one rule entry of `index.ts`, next to `GuardVerdict`, `matchesOption` and `FIND_BLOCKED_OPTIONS`. `checkToolCall` resolves the project root from `cwd` and dispatches `bash`, `edit` and `write`; both guards call it. The former rule exports (`checkCommand`, `checkPath`, `findProjectRoot`, `resolveReal`, `isInside`) are module-private.
- **Internal deepenings, same public interface.** Four path checks now share one internal path-policy helper and four option parsers share one internal option scanner. `parse` and its tokenizer types are exported from `rules.ts` only as an internal test seam, not from `index.ts`.

### Fixed

- **Transport config keys are risky.** `git -c protocol.ext.allow=always` let an `ext::` URL run a shell command. The `protocol.`, `uploadpack.`, `receive.`, `transfer.` and `ssh.` keys are now denied in `git -c`, `git config` and `GIT_CONFIG_*`.
- **git subcommands that run a shell command are denied.** `git submodule foreach`, `git rebase -x` / `--exec` and `git bisect run` ran a command the guard never read, such as a push.
- **macOS runners are wrappers.** `caffeinate`, `arch` and `xcrun` run the command after their options, so `caffeinate -i git push` was never checked. The guard now checks that command. An option it cannot read denies the call.
- **`trap` and `alias` bodies are checked.** `trap 'git push' EXIT` and `alias g='git push'` ran a command the guard never read. The guard now checks a `trap` body and each `alias` value as a script, as it does for `eval`.
- **`eval --` and an escaped blank in a brace.** The guard checked a command named `--` for `eval -- 'git push'`, and a brace scan ended at `\ `, so `{rm,-rf,~/Documents,\ }` was not dynamic. Both are now read as bash reads them.
- **Eight bypasses of the main bash guard are closed.** Command names are compared in lower case (`GIT push`, `RM -rf ~`; the macOS file system ignores case). A glob in a command name (`/bin/r[m]`, also after `xargs`) or in a redirect or `tee` target (`>> .gi?/config`) is denied. A NUL in `$'…'` (`\0`, `\x00`, `\000`, `\u0000`) is a parse error, since bash cuts the string there. CR is a word character, as in bash, so `echo a<CR>#; rm -rf ~` is checked as two commands. A glob folder segment that can match `..` (`rm -rf .?/x`) is denied.
- **A brace whose first `}` comes before the comma is dynamic.** Bash skips such a `}`, so `rm -rf ""{},/tmp/x}` expanded to `rm -rf } /tmp/x` and deleted outside the project. The guard now reads the rest of the word, not only up to the first `}`.
- **A session that starts in HOME without `.git` is no project.** Before, the root was the cwd, so each file in HOME was inside the project and `rm -r ~/Documents` passed. Now a root without `.git` that is the home folder or a folder above it (`/` too, by realpath) makes every path check deny: `rm`, a redirect or `tee` file, a `find` start path, and an `edit` / `write` path. `/dev/null`, the other safe write targets and the temp folder still pass. A non-git folder below HOME is still its own project. From HOME, `cd proj && rm -rf build` is blocked too: start Pi in the project folder.
- **Fewer false blocks from the `.git` writer rule.** A path the guard cannot read is refused only for a `.git` path segment, not `.github` or `.gitignore`; rsync's `-t` (`--times`) and option values such as `--exclude .git` are no longer read as the destination; `perl -M…` and `ruby -r…` are not in-place edits; and a quoted heredoc keeps its backslash-newlines, so a body line ending in `\` no longer swallows the delimiter.
- **`maxRepeatedLines: 1` no longer turns the repeated-line check off.** A value below 2 falls back to the default (8), like any other invalid value.
- **Line continuations and comments are read as bash reads them.** `git pu\⏎sh`, `git \⏎ push` and `\⏎ git push` ran `git push` past the guard, and `echo #<<EOF` hid the next line in a heredoc that bash never opens.
- **Other ways to push are push.** `git-push` / `/usr/lib/git-core/git-push`, `git send-pack`, `git http-push` and `git subtree push` are checked or denied like `git push`; command runners the guard cannot read through (`flock`, `watch`, `script`, …) are denied.
- **`.git/` is protected from file writers.** `cp`, `mv`, `install`, `ln`, `rsync`, `truncate`, `dd of=` and in-place `sed` / `perl` / `ruby` can no longer write into `.git/` (a written `.git/config` could set a push refspec to `main`), and `.git` is matched in any letter case.
- **`file://` paths.** An `edit` / `write` path given as a `file://` URL is checked as the path it names; before, `file:///etc/passwd` passed as a relative path inside the project.
- **Nesting is bounded through `eval` and `busybox` chains.** Every recursive route now enters nested commands through one gate that increments depth, checks the bound and copies the shell state. A long `eval` or `busybox` chain no longer bypasses the `MAX_DEPTH` bound; a foreground `eval` still follows `cd`, while a background one keeps its own folder.
