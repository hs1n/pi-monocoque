# 01: Confirmed bypasses of the main bash guard

**What to build:** A decision, then fixes. The main bash guard (`mono-guard-rules/rules.ts`,
`checkToolCall`) allows each command below. Bash would then delete or write outside the project
root, write into `.git/`, or push. The guard is a deny list against agent mistakes
(`docs/security.md` § 1), so a hostile agent is out of scope. Decide which forms a confused agent
could write by mistake, and fix those. Record the rest as accepted in `docs/security.md`.

**Blocked by:** none

**Status:** done

## Evidence

On 2026-12-30 at `6fe54510`, a probe called `checkToolCall("bash", { command }, <repo root>)`
on each command. The baselines `rm -rf ~`, `git push origin main` and `rm -rf /tmp/zz` were
denied. Each command below returned `ok: true`. The expected bash effect is from reading bash and
the guard; no command was run.

### Push

- [x] `git $'push\0' origin main`: bash cuts the ANSI-C string at the NUL.
- [x] `GIT push origin main`: the macOS file system ignores case; the guard does not.
- [x] `eval -- 'git push origin main'`: `eval` drops `--`.
- [x] `trap 'git push origin main' EXIT`: the trap body runs at exit.
- [x] `git submodule foreach 'git push origin HEAD:main'`
- [x] `git rebase -x 'git push origin HEAD:main' HEAD~1`
- [x] `git -c protocol.ext.allow=always ls-remote 'ext::sh -c git% push% origin% main'`
- [x] `caffeinate -i git push origin main`: a runner that the guard does not know (also `xcrun`,
      `arch`).
- [x] `shopt -s expand_aliases` + `alias g='git push'` + `g origin main` on later lines.

### Delete or write outside the root

- [x] `RM -rf ~`: case, as above.
- [x] `/bin/r[m] -rf ~`: a glob in the command name.
- [x] `{rm,-rf,~/Documents,\ }`: the brace scan stops at the escaped space.
- [x] `echo ${a-'}'}; rm -rf ~ #'`: the guard ends `${…}` at the quoted `}`.
- [x] `echo $((true); (rm -rf ~))`: bash falls back to a command substitution.
- [x] `: ${x:-<(rm -rf ~)}`: a process substitution inside a parameter default.
- [x] `echo a<CR>#; rm -rf ~` (a real CR byte): the guard reads CR as a blank and `#` as a comment.
- [x] `echo /Users/x/Documents | xargs -I@ find @ -exec rm -rf {} +`
- [x] `env cd docs; rm ../outside.txt`: an external `cd` does not move the shell.
- [x] `false && cd docs; rm ../outside.txt`: the `cd` does not run; the guard follows it.
- [x] `ln -s . l && cd l && rm ../outside.txt`: the new symlink does not exist at check time.
- [x] `ln -s .. up && rm -rf up/sibling-project`
- [x] `rm -rf .?/sibling-project`: `.?` matches `..` in bash 3.2.
- [x] `rm -rf $'..\0'/sibling-project`

### Write into `.git/`

- [x] `echo '[core]' >> .gi?/config`: a glob in a redirect target.

## Notes

- The read-only guard of `scout` and `reviewer` is an allowlist. It already denies most of these
  forms: commit `04f74e3c` closed parentheses, braces, leading globs and CR there.
- Cheap first fixes, if accepted (all done on 2026-12-30):
  - compare command names without case;
  - deny a glob in a command name or a redirect target;
  - deny a NUL in `$'…'`, and treat CR as a word character;
  - check `eval`, `trap` and `alias` bodies, and unwrap the known runners.
- A `cd` that may not run (`false && cd`, `env cd`) needs the guard to stop following `cd` after
  `&&`, `||` or a non-builtin `cd`.

## Comments

- 2026-12-30: The eight cheap forms are fixed in the next commit (ticked above). Command names
  are compared in lower case. A glob in a command name (also after `xargs`) or in a write target
  is denied. A NUL in `$'…'` is a parse error. CR is a word character, as in bash. A glob folder
  segment that can match `..` is denied for `rm` and `find`. The other items stay open.
- 2026-12-30: `eval --` and the escaped blank in a brace are fixed too. Then `trap` and `alias` bodies are checked as scripts. Then `caffeinate`, `arch` and `xcrun` became wrappers. Then `git submodule foreach`, `git rebase --exec` and `git bisect run` are denied. Then the `protocol.`, `uploadpack.`, `receive.`, `transfer.` and `ssh.` config keys count as risky. Then a `cd` after `env`, `nohup` or another external wrapper no longer moves the guard's folder. Then a word with an `xargs` replace marker counts as input the guard cannot see. Then `ln -s` to the root, above it or outside it is denied. Four items stay open: three `${…}` / `$((…))` parsing forms, and `false && cd`.
- 2026-12-30: The last four items are fixed. A `${…}` word now ends at the first `}` that is
  not quoted, as in bash. A `<(…)` or `>(…)` in it is checked as a process substitution. A
  `$((…))` that does not close with `))` is a command substitution, so its body is checked as a
  script. A `cd` after `&&` or `||` now holds only for the later `&&` members of its list. After
  the list, the folder is unknown. All 24 items are ticked. Out of scope: a `cd` in an `if` body,
  `cd x || rm ../y`, and `cd x && true & rm ../y` (a list in the background).
- 2026-12-30: The three out-of-scope `cd` forms are fixed: `if false; then cd x; fi; rm ../y`,
  `cd x || rm ../y` and `cd x && true & rm ../y`. A `cd` in a loop body stays open. The guard
  reads only the first pass, so `for d in a b; do rm x; cd ..; done` is allowed.
