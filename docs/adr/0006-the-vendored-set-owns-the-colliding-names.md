# The vendored set owns the colliding skill names

**Status: superseded by [ADR-0008](./0008-the-pipeline-advisor-and-args-are-deleted.md).** The in-package skill set no longer exists, so no name collides.
The body below is kept as history.

`research`, `implement` and `code-review` exist in both upstream collections: Matt Pocock's
`mattpocock/skills` and this repo's `packages/rpiv-pi/skills/`. Pi resolves a skill by directory
name and dispatches it through `/skill:<name>`, so a name may hold exactly one body. Two copies
mean one body never runs and nothing reports the loss.

The fork resolved the collision by giving all three names to the **vendored** copies and deleting
the in-package bodies. `CONTEXT.md` used to forbid that (`_Avoid_: ... deleting rpiv-pi's`). This
decision reverses that rule, and replaces the rule with the mechanism that made the old one
necessary: the names now belong to one side, and `npm run check:skill-names` fails if a name ever
appears in both sets again.

## Where the bodies came from

The three vendored skills are upstream's, at tag `v1.3.2`, kept verbatim like the rest of
`skills/matt-pocock/` (`skills/matt-pocock/README.md`). Their size and shape are nothing like the
bodies they replaced: upstream `research` is 12 lines against 385, `implement` 17 against 166,
`code-review` 89 against 565. Upstream writes no `.mono/artifacts/` file, dispatches at most two
subagents, and assumes no plan format, no checkbox, no reconciliation directives and no
`advisor()` call.

Deleting the in-package bodies therefore removes capability as well as files:

- `research` no longer writes a fixed section schema or a `status:` frontmatter block. It writes
  one Markdown file and leaves the location to the repo.
- `implement` no longer reads a plan, flips its checkboxes, writes `#### Reconciliation`
  directives, or hands off to `validate`. It implements the spec or tickets it is given and
  commits.
- `code-review` no longer writes `.mono/artifacts/reviews/`, no longer merges findings into one
  severity map, and no longer calls `advisor()`. It reports two unmerged axes in the conversation.

Three briefs lose their only dispatcher and are deleted with them: `scope-tracer`,
`claim-verifier`, `peer-comparator`. So are the two `_shared` helpers only the old `implement`
ran, `reconcile-lint.mjs` and `reconcile-directives.mjs`, and the self-tests that read the deleted
bodies.

## What deliberately did not change

The repo keeps its artifact layout, because the vendored bodies leave it to the repo:

- Research documents stay at `.mono/artifacts/research/<YYYY-MM-DD_HH-MM-SS>_<topic>.md`. Upstream
  `research` says to save "where the repo already keeps such notes", so that path is the
  instruction, and `blueprint` and `quick-plan` keep reading it. (At the time of this decision,
  `design` and `slice` read it too. Both were removed later; see the rpiv-pi CHANGELOG.)
- Plans stay at `.mono/artifacts/plans/`, produced by `blueprint` and `quick-plan` (and by `plan`
  until its removal), stitched by `elaborate`, and read by `validate` and `revise`. Only the
  executor changed, and it no longer flips checkboxes.
- `.mono/artifacts/reviews/` stays as a **legacy** bucket: files written before the swap still
  index and still route to `/skill:commit`.

## Considered Options

- **Keep the exclusion, leaving the names to the in-package bodies** — that was the state before
  this decision, and it is what `CONTEXT.md` recommended. Rejected because the repo then ships two
  parallel methods and the vendored `ask-matt` router points at names that resolve to the other
  method: `/implement` from upstream's router ran a plan executor, and `/code-review` ran a
  review that writes a document upstream's own text never mentions.
- **Rename one side** (`mp-code-review` and so on) — rejected: upstream's bodies name each other
  in prose (`implement` says to call `code-review`), so a rename strands those references, and the
  router would still name the old ones.
- **Port the in-package contract into the vendored names** — rejected for now: it would turn three
  verbatim files into ~1000 lines of fork-written skill text, and the vendored directory's whole
  value is that drift from upstream is detectable by hash. Revisit only if the lost capability
  (fixed research schema, plan checkboxes, review artifacts) turns out to be load-bearing in
  practice.
- **Keep the three deleted briefs and the two helpers, unreferenced** — rejected for the same
  reason `0005` removed the workflow runtime: an unreferenced roster reads as intent.

## Consequences

- The pipeline names are upstream's method now. A developer who wants the old plan executors has
  no in-repo skill for them; `git log -- packages/rpiv-pi/skills/implement` recovers the body.
- `validate` still reads a plan's `#### Automated Verification` items, but nothing in the pipeline
  guarantees they were run phase by phase. Its wording no longer promises that.
- `revise` accepts a review document only when the developer supplies one; the pipeline no longer
  produces it.
- `rpiv-advisor` loses its only **skill-side** prompt: no in-package body tells the model to call
  `advisor()` any more. The tool itself is unchanged and still model-invoked — `docs/architecture.md`
  has always said a skill is not what calls it — so the package stays, with its README corrected
  rather than deprecated.
- Skill counts move: `packages/rpiv-pi/skills/` 23 → 20, `skills/matt-pocock/` 24 → 27, subagent
  briefs 15 → 12. Total installed skills stay at 49; model-invocable ones go 17 → 20.
