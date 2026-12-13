# 05: Merge the two subagent docs

**What to build:** A reader who wants to know how briefs, models, transcripts and the worker
guard work finds one document, not two that say the same thing in different words.
`packages/rpiv-pi/docs/subagents.md` (160 lines) and `packages/mono-subagent/README.md` (305 lines)
both have sections for briefs, models, transcripts and worker safety.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `packages/mono-subagent/README.md` owns the `Agent` tool: profiles, briefs, models,
      transcripts and the worker guard.
- [x] `packages/rpiv-pi/docs/subagents.md` keeps only what is about rpiv-pi (which skills dispatch
      which brief, `/mono-models`), and links to the README for the rest — or is deleted, if
      nothing rpiv-pi-specific is left.
- [x] Every link to `subagents.md` from other files still resolves:
      `git grep -n 'subagents.md'` shows no link to a removed heading or file.
- [x] No fact is lost: each section of the old `subagents.md` is either kept or has the same fact
      in the README.
- [x] `npm run check` passes.

## Comments

Opened 2026-12-14 from the re-check in ticket 01 (row D7). Both files changed on 2026-12-11, and
`f5dd2eef` and `6098628b` added more to the README since, so the README is the newer of the two.

2026-12-14: Done in the working tree, not committed. `subagents.md` stays (160 → 83 lines),
because `.mono/guidance/.../briefs/architecture.md:69` tells authors to add each new brief to it.
`packages/mono-subagent/README.md` is 305 → 306 lines.

Where each old section of `subagents.md` went:

| Old section | Outcome |
| --- | --- |
| Intro (profile table, `scout` guard, call example) | Cut to a pointer to the README. The README has the table, `maxConcurrency` 6 and the allowlist. The call example stays. |
| The brief file | Cut to `skills/_shared/briefs/` and `brief-dirs.ts`, with a link to README `#briefs`. Each frontmatter fact is in the README Briefs section. |
| Add a project brief | Removed. Links to README `#where-the-tool-finds-briefs` and `#limits-on-a-project-brief`. Moved into the README: "you do not have to restart Pi" and "the tool does not read `.rpiv/briefs/`" (backed by `briefs.test.ts:67`). |
| Briefs that investigate / verify | Kept. New **Used by** column, from the **Subagent dispatch** line of each skill. |
| No brief uses `worker` | Kept, shorter. "A worker can run tests; a scout cannot" is in the README intro. |
| Models | Kept the `/mono-models set/unset agents` lines and the `models-config.md` link. The order of the layers is in README `#models`. |
| Overview and transcripts | Removed. Each fact is in README `#overview-of-parallel-children` and `#transcripts`. |
| Worker safety | Removed. README `#worker-safety` has each fact and more. |
| Upgrading from the named agents | Kept unchanged (rpiv-pi `agents-migration.ts` and rpiv-pi `models.json` keys). |

Also fixed: the README said rpiv-pi offers 15 bundled briefs; the directory has 12. The
`packages/rpiv-pi/README.md:108` link text now matches the new content.

`git grep -n 'subagents.md'` hits and verdicts:

- `.mono/guidance/packages/rpiv-pi/skills/_shared/briefs/architecture.md:69`: text path, file exists. OK.
- `.scratch/post-vendored-swap/issues/01-…md:46,57,70`: tracker text, no link. OK (line 57 cites old line 64, a historical note).
- `.scratch/post-vendored-swap/issues/05-…md` (this ticket): text, no link. OK.
- `packages/rpiv-pi/CHANGELOG.md:22,24`: text "See `docs/subagents.md`", file exists, no anchor. OK.
- `packages/rpiv-pi/README.md:108`: link `./docs/subagents.md`, file exists, no anchor. OK.
- `packages/rpiv-pi/docs/architecture.md:23`: link `./subagents.md`, file exists, no anchor. OK.

The new links from `subagents.md` to README `#briefs`, `#where-the-tool-finds-briefs`,
`#limits-on-a-project-brief` and `#models` all match README headings. No README heading changed.

`npm run check` exited 0. `node scripts/check-file-sizes.mjs`: "OK — 91 files within ratchet
(91 baselined, 0 new under cap)." It guards only `packages/rpiv-pi`.
