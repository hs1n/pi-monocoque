# Issue tracker: local markdown

Issues and specs for this repo live as markdown files under `.scratch/`. No CLI, no network,
and no repo setting — which also makes them **committed**: `.scratch/` is deliberately not in
`.gitignore`, so a ticket outlives the session and travels with a clone. That is the opposite
posture from `.artifacts/`, which is ignored and local-only; keep the two straight —
artifacts are scratch, tickets are durable.

_Follows the issue-tracker convention of [`mattpocock/skills`](https://github.com/mattpocock/skills)
(MIT), restated in this repo's own words. The engineering skills read this file to learn where
to publish and how to query, so keep the operation names and the section titles stable — they
are what those skills look up._

## Layout

```
.scratch/<feature-slug>/
├── spec.md                        — the spec, when there is one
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
  A criterion can end in a command marker: `` check: `<cmd>` ``, for example
  `` - [ ] the tests pass check: `npm test` ``. `/goal --ticket` then runs that command to decide
  the criterion. A trailing backtick span without `check:` is plain text, not a command.
- `## Comments` — appended conversation, at the bottom of the file.

## Which document wins

**This file does.** The engineering skills are handed this configuration and treat it as the
description of their tracker; a skill's own embedded template is a default for projects that
have not chosen otherwise. When the two disagree about a spelling, follow this file — and where
a skill's template describes something better, change *this* file to match it. The correction
runs toward whatever writes the files, because a config that misdescribes its writer is a trap.

The spellings above came from the output of two ticket-writing skills that this repo no longer
has. The tickets in `.scratch/` use them.

## Publisher conventions

- A skill told to **publish to the issue tracker** writes a new file under
  `.scratch/<feature-slug>/`, creating the directory when it isn't there yet.
- A skill told to **fetch the relevant ticket** reads the file at the referenced path; the
  caller normally passes the path or the issue number directly.

## Enforcement

**The format is documented, not checked.** No script reads `.scratch/`, and no hook fails a
commit over a ticket. This was decided in `.scratch/local-ticket-format/issues/02`, not left out:

- The `scripts/check-*.mjs` guards protect code that ships. A hook that blocks a commit over a
  note adds a gate for little gain in a one-person repo.
- A missing field shows when the ticket is read; it does not corrupt anything.

Reconsider when a second person files tickets, or when a reader misses a ticket because of its
spelling. The
check would then be a read-only script with a tested parser, in the same chain as the other
guards, silent when `.scratch/` has no tickets.

## Pull requests as a request surface

**No.** Nothing routes external PRs through triage here — and a local tracker has no PR
concept to route anyway. The flag exists on the GitHub and GitLab tracker variants; it has no
meaning in this one.

## Known gap

**A terminal status was added on purpose: `done`.** The five triage roles have no "finished" value.
`triage-labels.md` defines `done`; no skill writes it, so a skill that rewrites a ticket's status
could set a triage role over it.
