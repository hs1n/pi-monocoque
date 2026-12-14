# 01: Guards fail loudly when their target path moves

**What to build:** A guard whose hard-coded target disappears stops reporting success. Three of them
react to a moved target by shrinking their coverage in silence or by blaming an innocent file, so a
rename that forgets one of them still looks green. Each guard names the missing path and exits
non-zero, and the exit contract in its header says so.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `check-no-decision-codes.mjs` exits 1 when a directory in `GUARDED_DIRS` is missing, naming the directory.
- [x] `check-no-decision-codes.mjs` exits 1 when a guarded directory holds no `.ts`, so an emptied tree cannot pass.
- [x] `check-unused-deps.mjs` exits 1 naming `SIBLINGS_SOURCE` when that file is missing.
- [x] `check-unused-deps.mjs` exits 1 when the registry parses to zero sibling names.
- [x] `check-file-sizes.mjs` exits 1 when a baseline entry has no on-disk file, telling the reader to run `--update-baseline` in the same commit.
- [x] `check-file-sizes.mjs` exits 1 when a `GUARDED_ROOTS` directory is missing, naming it.
- [x] Each guard's header comment states the exit contract it now has.
- [x] `.mono/guidance/scripts/architecture.md` guards the new rows.
- [x] Simulating a missing target for each guard turns it from a green run into a named failure; `npm run check` and the pre-commit chain stay green.

## Comments

Observed during the `rpiv-core` → `orchestrator` rename: the rename broke all three paths, and only a
by-hand `rg` found it. The evidence, reproduced by pointing a `/tmp` copy of each script at a
non-existent directory:

- `check-no-decision-codes.mjs` printed `OK — no parenthesized decision-code citations in scoped
  *.ts (scanned 35 files)` and exited 0. The count had dropped from 104 to 35 — `walkTs` returns `[]`
  for a missing dir, so the guard quietly shrank to the one directory that still existed.
- `check-unused-deps.mjs` exited 1, but the message blamed `packages/rpiv-pi/package.json`
  `peerDependencies: @hs1n/rpiv-web-tools` and told the reader to move an import. The real cause was
  that `siblings.ts` could not be found, so the allowlist came back empty and every sibling peer entry
  read as an orphan.
- `check-file-sizes.mjs` printed `note: 69 baseline entries have no on-disk file (pruned at the next
  --update-baseline)` and exited 0. With the 69 keys stale, every file fell back to the new-file caps
  (1,000/3,000 lines) and the ratchet guarded nothing.

The three share one shape: `existsSync` turns "the thing I guard is gone" into "nothing to complain
about". The count in the printed summary is the only trace, and nothing reads it.

**Outcome.** All three name the broken target and exit 1. Verified by probe, not by reading:

- `check-no-decision-codes.mjs` with a missing `GUARDED_DIRS` entry → `directory not found`, exit 1; with a dir that exists but holds no `.ts` → `no *.ts found under it`, exit 1.
- `check-unused-deps.mjs` with a missing registry → names `SIBLINGS_SOURCE`, exit 1, no orphan report.
- `check-file-sizes.mjs` with a missing `GUARDED_ROOTS` entry → exit 1, and `--update-baseline` fails the same way rather than writing an empty baseline; with one stale baseline key → `Found 1 baseline entry(ies) with no on-disk file`, exit 1.

The new-file ratchet-them-in notice stays non-fatal — that was its documented contract and the ticket
did not change it. `npm run check`, the three guards and the suite (146 files, 2768 tests) are green.
