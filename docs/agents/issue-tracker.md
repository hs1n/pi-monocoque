# Issue tracker: local markdown

Issues and specs for this repo live as markdown files under `.scratch/`. No CLI, no network,
and no repo setting — which also makes them **committed**: `.scratch/` is deliberately not in
`.gitignore`, so a ticket outlives the session and travels with a clone. That is the opposite
posture from `.mono/artifacts/`, which is ignored and local-only; keep the two straight —
pipeline artifacts are scratch, tickets are durable.

_Follows the issue-tracker convention of [`mattpocock/skills`](https://github.com/mattpocock/skills)
(MIT), restated in this repo's own words. The engineering skills read this file to learn where
to publish and how to query, so keep the operation names and the section titles stable — they
are what those skills look up._

## Layout

```
.scratch/<feature-slug>/
├── spec.md                        — the spec, when there is one
├── map.md                         — a wayfinder map, when there is one
└── issues/
    ├── 01-<slug>.md               — one file per ticket, numbered from 01, blockers first
    └── 02-<slug>.md
```

One ticket per file, never a single combined tickets file.

`triage` also reads and writes a repo-root `.out-of-scope/` directory: persistent records of
rejected requests, one file per rejection, so a duplicate is recognised instead of re-litigated.
It is **not** gitignored, for the same reason `.scratch/` is not — the record's whole value is
surviving the session that wrote it. Something closed as `wontfix` because it is *already
implemented* does not belong there: a false rejection poisons every later dedup check.

A ticket carries these fields with these literal spellings, in this order:

- `# <NN>: <title>` — the heading. `NN` is the ticket's number, zero-padded to two digits and
  agreeing with the filename's prefix.
- `**What to build:**` — what the ticket makes work, from the user's perspective rather than as
  a layer-by-layer list.
- `**Blocked by:**` — the numbers and titles of the tickets gating this one, or the literal
  string `None (can start immediately)`.
- `**Status:**` — one of the five triage roles in [`triage-labels.md`](./triage-labels.md), or
  `done` for a finished ticket (see [Closing a ticket](./triage-labels.md#closing-a-ticket-done)).
  A ticket is open unless its status is `done` or `wontfix`.
- `- [ ]` — an acceptance criterion, one per line, as an unticked task-list item.
- `## Comments` — appended conversation, at the bottom of the file.

## Which document wins

**This file does.** The engineering skills are handed this configuration and treat it as the
description of their tracker; a skill's own embedded template is a default for projects that
have not chosen otherwise. When the two disagree about a spelling, follow this file — and where
a skill's template describes something better, change *this* file to match it. The correction
runs toward whatever writes the files, because a config that misdescribes its writer is a trap.

The spellings above are `to-spec`'s and `to-tickets`' own, and they were derived by running
them and reading the output rather than by reading the skills. The first run emitted two fields
this file had never mentioned and spelled the two it did mention differently.

## Publisher conventions

- A skill told to **publish to the issue tracker** writes a new file under
  `.scratch/<feature-slug>/`, creating the directory when it isn't there yet.
- A skill told to **fetch the relevant ticket** reads the file at the referenced path; the
  caller normally passes the path or the issue number directly.

## Enforcement

**The format is documented, not checked.** No script reads `.scratch/`, and no hook fails a
commit over a ticket. This was decided in `.scratch/local-ticket-format/issues/02`, not left out:

- The writers are skills (`to-spec`, `to-tickets`), and their output already has the documented
  form. A hand-written ticket is the case that would drift, and the repo has none.
- The `scripts/check-*.mjs` guards protect code that ships. A hook that blocks a commit over a
  note adds a gate for little gain in a one-person repo.
- A missing field shows when the ticket is read; it does not corrupt anything.

Reconsider when tickets start being written by hand, when a second person files them, or when a
reader (for example a `wayfinder` frontier scan) misses a ticket because of its spelling. The
check would then be a read-only script with a tested parser, in the same chain as the other
guards, silent when `.scratch/` has no tickets.

## Pull requests as a request surface

**No.** Nothing routes external PRs through triage here — and a local tracker has no PR
concept to route anyway. The flag exists on the GitHub and GitLab tracker variants; it has no
meaning in this one.

## Wayfinding operations

`/wayfinder` reads this section. Its **map** is a file; each **ticket** is a child file.

- **Map** — `.scratch/<effort>/map.md`, carrying the destination, the standing notes, the
  decisions so far, and the fog.
- **Child ticket** — `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the
  question in the body. `**Type:**` records the kind; `**Status:**` records `claimed` /
  `resolved`.
- **Blocking** — `**Blocked by:**` near the top, in the canonical form above. A ticket is
  unblocked once every file it names is `resolved`.
- **Frontier query** — scan `.scratch/<effort>/issues/` for files that are open, unblocked and
  unclaimed; lowest number wins.
- **Claim** — set `**Status:** claimed` and save before any work begins.
- **Resolve** — append the answer under an `## Answer` heading, set `**Status:** resolved`, then
  append a gist-plus-link pointer to the map's decisions in `map.md`.

## Known gaps

Recorded rather than papered over — each is a place where this arrangement can fail silently.

- **A terminal status was added on purpose: `done`.** The five triage roles have no "finished"
  value, so the first finished ticket (`local-ticket-format/01`) kept `ready-for-agent`.
  `triage-labels.md` now defines `done`; no skill writes it, so a skill that rewrites a ticket's
  status could set a triage role over it. `wayfinder`'s own tickets still use `claimed` /
  `resolved`.
- **Re-running the setup skill would undo the spellings above.** The *readers* are fine, and the
  earlier suspicion that they hardcode the other form was wrong: `triage` calls its role names
  canonical but says "the actual label strings used in the issue tracker may differ", and
  `wayfinder` says where the map, tickets, blocking and frontier queries "physically live is
  tracker-specific" and sends the agent to this file's Wayfinding section. Both consult *this*
  file, so the bold form reaches them.

  The hazard is one level up. `/setup-matt-pocock-skills` regenerates `docs/agents/` from seed
  templates it ships, and its local-markdown seed describes the **plain** form — a `Status:` line,
  a `Blocked by: NN, NN` line. Re-running that skill would overwrite this file and restore exactly
  the drift the canonical spelling exists to remove, with nothing to announce it. Edit this file
  rather than regenerating it, and re-apply the section above if it is ever regenerated.
