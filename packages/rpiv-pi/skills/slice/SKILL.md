---
name: slice
description: Decompose a research artifact into independent vertical slices — each a self-contained, separately-designable unit — and write a slice map to .mono/artifacts/slices/ with a machine-readable `slices:` frontmatter array. A research artifact is required (it is the cut's grounding); confirms the decomposition with you before writing. Feeds a per-slice design fanout.
argument-hint: "<research-path> | --research <path>"
shell-timeout: 10
disable-model-invocation: true
---

# Slice

You decompose a feature into **independent vertical slices** and write a slice map. You do **not** design, plan phases, write implementation steps, or self-review — a later design pass fills each slice in. A research artifact grounds the cut (every slice's `Draws on:` cites real `file:line`s from it); you confirm the decomposition with the developer before writing.

## Input

`$ARGUMENTS` is a path to a research artifact — normally a `.mono/artifacts/research/*.md` file, positional or as `--research <path>` (two spellings of the same input). Decompose from scratch via Steps 1–6, grounded in that research. The research artifact is **required**: if the argument is missing or empty, print an error and stop — it's a dispatch error, not an empty research doc. Take the path you are given: the vendored `research` body saves its file where the repo already keeps such notes.

## Metadata

```!
node "${SKILL_DIR}/../_shared/now.mjs"
echo
node "${SKILL_DIR}/../_shared/git-context.mjs"
```

Copy values verbatim — do not reformat the timezone offset. `<iso>` is the first tab-separated field on line 1; `<slug>` is the second.

## What a slice is

A vertical slice is a coherent, independently-buildable capability that cuts through whatever layers it needs (data → logic → surface). Good slices are:

- **Independent** — designable and reviewable on their own; minimize cross-slice coupling.
- **Vertical** — a user- or system-meaningful capability, never a horizontal layer ("all the types", "all the tests").
- **Right-sized** — chewable by a single design pass each: one coherent architecture decision resting on a bounded, fully-cited real footing (the `file:line`s the design must read). That design pass does NO discovery, so under-citing a slice's `Draws on` does not make it smaller — it starves the design pass. Not measured by clock time.
- **Honest about dependencies** — when slice B genuinely needs slice A first, record it in `deps`. Keep real deps rare; if everything depends on everything, the cut is wrong.
- **Complete and conserved** — the brief decomposes into ID'd `coverage:` units, each claimed by some slice's `covers:`. The set is frozen at the first cut: a re-cut may redistribute units across slices, never drop one to shrink a slice.

## Flow

1. Input → 2. Decompose → 3. Resolve ambiguity → 4. Confirm → 5. Write → 6. Summary

## Steps

1. **Input.** Read the research path FULLY (no limit/offset) and read the key source files it cites — these are your grounding. A missing or empty argument is a dispatch error: print an error and stop — run `research` first, so a research artifact is always available to cut from.
2. **Decompose.** Identify the capabilities the work delivers, then group them into independent vertical slices by **mechanism, not by location** — a shared package, file, or subsystem is never itself a reason to group two units; one mechanism may claim many coverage units, or one, and unit count is not the test. First enumerate the brief's **coverage units** — the distinct observable outcomes it asks for, each with a short stable `id` (`c1`, `c2`, …) and a one-line `brief` — then assign every unit to the slice(s) that deliver it via each slice's `covers:`, so every unit is claimed by at least one slice. Every slice's `Draws on:` cites a real `file:line` from the research read in Step 1 — write the **repo-root-relative path** (`packages/billing/src/invoice.ts:NN`), never a subdirectory-relative form (`src/invoice.ts:NN`) or a bare basename (`invoice.ts:NN`).
3. **Resolve ambiguity.** Settle from the research/code wherever you can. When a genuine decomposition fork remains (e.g. "is this finding in scope for the brief, or deferred?"), use `ask_user_question` with 2–4 concrete options — **one at a time**, wait for the answer. **Granularity is not such a fork** — how finely to cut is settled by the slicing rules in this skill, not by the developer; never offer "N vs M slices" options.
4. **Confirm the decomposition.** Once, before writing: `ask_user_question` — "{N} slices for {topic}. Slice 1: {name}. Slices 2–N: {brief}. Approve?". Header "Slices". Options: "Approve (Recommended)" (write the map); "Adjust slices" (reorder/merge/split); "Change scope" (add/remove). Apply the answer, then write.
   - `Header` is capped at ≤16 characters (`MAX_HEADER_LENGTH = 16` — longer values are rejected).
5. **Write the slice map** (below) with `status: ready`.
6. **Print the path**, then a one-line summary: `<N> slices: <comma-separated titles>`.

## Output document

Path: `.mono/artifacts/slices/<slug>_<topic>.md` — `<slug>` is the second field of the metadata block; `<topic>` is a brief kebab-case description.

The frontmatter **must** carry a `slices:` array and `slice_count`, and `slice_count` **must equal both** the array length **and** the number of `## Slice N:` headings in the body (a downstream derive-check rejects any mismatch). It **must** also carry a `coverage:` array of `{ id, brief }` units, with every unit's `id` appearing in at least one slice's `covers:`. On a re-slice the `coverage:` array is frozen — carry it forward verbatim.

```markdown
---
date: <iso>
author: <author from metadata>
repository: <repo>
branch: <branch>
commit: <commit>
topic: "<Topic>"
source: <research-path | "brief">
status: ready
slice_count: <N>
coverage:
  - { id: c1, brief: "<an observable outcome the brief asks for>" }
  - { id: c2, brief: "<an observable outcome the brief asks for>" }
slices:
  - { n: 1, title: "<title>", deps: [], covers: [c1] }
  - { n: 2, title: "<title>", deps: [1], covers: [c2] }
tags: [slices]
---

# Slices: <Topic>

## Slice 1: <title>
**Scope:** <what this slice delivers, end to end>
**Draws on:** <research sections / file:line this slice rests on>
**Depends on:** none
**Out of scope:** <what belongs to other slices>

## Slice 2: <title>
**Scope:** ...
**Draws on:** ...
**Depends on:** Slice 1 (<why>)
**Out of scope:** ...
```

## Hard rules

- Exactly one `## Slice N:` heading per `slices:` entry; `slice_count` == array length == heading count. Number `n` contiguously `1..N`.
- Every `coverage:` unit is claimed by ≥1 slice's `covers:`; on a re-slice, conserve the frozen `coverage:` array verbatim — redistribute `covers:`, never drop a unit.
- **Scope boundaries, not designs.** No architecture decisions, no file maps, no implementation steps — a later design pass fills each slice in.
- **No subagents, no self-review.** Ground the cut in the supplied research artifact; do not run discovery agents.
- **Read the research before decomposing; confirm the decomposition before writing.**
