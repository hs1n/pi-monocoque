# `/tmp` is a scratch folder for shell writes and `rm`, not for `edit` or `write`

## The context

The main bash guard denies a write or an `rm` outside the project root. It allowed one scratch
folder: Node's `os.tmpdir()`. On macOS that is `/var/folders/…/T`, not `/tmp`. Models write to
`/tmp` by habit. So `> /tmp/x`, `tee /tmp/test.log` and `rm /tmp/x` were denied, and the agent
spent turns on other ways to write. It could `mkdir /tmp/work` and `cp` into it, but it could not
clean up.

The guidance of `mono-guard-rules` also says: do not widen `checkPath` to the temp folder.
`test/setup.ts` puts `HOME` under the system temp folder, so a temp exception for `edit` and
`write` would make `~/.bashrc` and every test fixture writable.

## The decision

**The scratch folders are the system temp folder, `/tmp` and `/private/tmp`** (`tempRoots` in
`mono-guard-rules/rules.ts`).

- **Shell writes.** A redirect or `tee` may write anywhere in a scratch folder
  (`isSafeWriteTarget`).
- **`rm`.** `rm` may remove an absolute path strictly inside a scratch folder, after symlinks,
  with no `..` (`isTempRmTarget`). It may not remove a scratch folder itself, or a glob right
  under it (`rm -rf /tmp/*`).
- **Never scratch.** The home folder and the project root are never scratch, even when they live
  in a scratch folder. A target inside or above either one keeps the normal rules.
- **`edit` and `write` do not change.** `checkPath` still allows only the project. The reason in
  the context still holds.

## Consequences

- The agent can keep logs and patches in `/tmp` and clean them up, as it expects to.
- `/tmp` is shared by every user and program on the machine. The agent can delete a file that
  another program put in a subfolder of `/tmp`. This is accepted: the guard stops mistakes, and a
  path inside `/tmp` is not the user's work.
- A project in `/tmp` keeps the normal rules, so `rm -rf` of its root stays denied.

## What is not decided

- A scratch folder for `edit` and `write`, such as `.artifacts/` in the project. Today they can
  already write in the project.
- `cp` and `mkdir` outside the root. The guard does not check them today.
