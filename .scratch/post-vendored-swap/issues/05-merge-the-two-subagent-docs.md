# 05: Merge the two subagent docs

**What to build:** A reader who wants to know how briefs, models, transcripts and the worker
guard work finds one document, not two that say the same thing in different words.
`packages/rpiv-pi/docs/subagents.md` (160 lines) and `packages/mono-subagent/README.md` (305 lines)
both have sections for briefs, models, transcripts and worker safety.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `packages/mono-subagent/README.md` owns the `Agent` tool: profiles, briefs, models,
      transcripts and the worker guard.
- [ ] `packages/rpiv-pi/docs/subagents.md` keeps only what is about rpiv-pi (which skills dispatch
      which brief, `/mono-models`), and links to the README for the rest — or is deleted, if
      nothing rpiv-pi-specific is left.
- [ ] Every link to `subagents.md` from other files still resolves:
      `git grep -n 'subagents.md'` shows no link to a removed heading or file.
- [ ] No fact is lost: each section of the old `subagents.md` is either kept or has the same fact
      in the README.
- [ ] `npm run check` passes.

## Comments

Opened 2026-12-14 from the re-check in ticket 01 (row D7). Both files changed on 2026-12-11, and
`f5dd2eef` and `6098628b` added more to the README since, so the README is the newer of the two.
