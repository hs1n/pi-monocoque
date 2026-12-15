# The extension directory is named for its role

**Status: superseded by [ADR-0008](./0008-the-pipeline-advisor-and-args-are-deleted.md).** The extension no longer exists.
The body below is kept as history.

`packages/rpiv-pi/` ships **one** Pi extension. It lived at `extensions/rpiv-core/`, a name that
describes a rank rather than a job: "core" means something only when other extensions sit beside it.
Upstream's package had that arrangement, so the name arrived with the fork, and the fork then deleted
most of the siblings it referred to. Every reader of the path had to work out what it was core *of*,
and the answer was "of a layout this repo does not have".

The directory is now `extensions/orchestrator/`, which is the job the extension does: it registers
the session hooks and the `mono-*` commands, and owns no tools at all. `siblings.ts` stays the single
source of truth for the tool surfaces that live elsewhere.

## Why the depth is part of the decision

Two modules resolve a path by walking a fixed number of levels up from their own location:

| module | walk | resolves to |
| --- | --- | --- |
| `paths.ts` | `dirname` three times | `packages/rpiv-pi/` |
| `siblings.ts` | `new URL("../../../../packages/", import.meta.url)` | `<repo>/packages/` |

Both are **fail-soft**. A wrong answer does not throw: `paths.ts` feeds `BUNDLED_SKILLS_DIR`, so an
empty enumeration only logs `[mono] could not enumerate bundled skills` and disables the
shadowed-skill warning, and `siblings.ts` silently falls back to the npm spec when it cannot find a
sibling package directory. Renaming inside the same depth leaves both correct, which is why this ADR
moves a directory and nothing else.

The obvious tidier variant — flatten the extension's 33 modules up into `extensions/` — was
rejected on the same grounds. Pi's discovery gives a directory's own `index.ts` priority over
everything under it (`resolveExtensionEntries` in `dist/core/package-manager.js`, and the "No
recursion beyond one level" comment in `dist/core/extensions/loader.js`). A flattened `extensions/`
would therefore work only because `extensions/index.ts` shadows the 32 modules beside it, and
would break in a way nothing reports the day that file is renamed. The layout would rest on a rule
`docs/extensions.md` does not state, to buy nothing.

## Considered Options

- **Keep `rpiv-core`** — rejected on the reason above. A name that points at a deleted arrangement
  costs every reader a question, and the fix is one `git mv`.
- **Flatten into `extensions/`** — rejected: the two fail-soft walks break silently, and the
  discovery rule the layout would depend on is undocumented.
- **Rename to `runtime` or `core`** — rejected. `runtime` describes where the code runs rather than
  what it does, and bare `core` keeps the rank problem without the prefix that named the family.
- **Lift the model-management subsystem into its own sibling package** — rejected as premature.
  `models-config.ts` is imported by eight modules across the extension, and the zero-cross-imports
  contract forbids siblings importing each other, so the split would force a third shared package and
  add an install target for a package whose largest source file is 367 lines. The file-size ratchet is
  the trigger to revisit it, and it is not under pressure.

## Consequences

- **A settings entry naming the old path stops working, silently.** A `packages[]` entry of the form
  `{"source": "…pi-monocoque…", "extensions": ["!…/rpiv-core/index.ts"]}` is an *exclusion*, and
  `isEnabledByOverrides` starts from `enabled = true`: once the pattern matches nothing, the extension
  it was disabling comes back on. This is not hypothetical — it was the maintainer's own settings.
  The fix is to name `orchestrator/index.ts`, or to drop the object for a plain source string.
- **The guidance tree moved with it.** `guidance.ts` resolves `.mono/guidance/<subPath>/architecture.md`
  by mirroring the touched file's directory, so `.mono/guidance/packages/rpiv-pi/extensions/rpiv-core/`
  was renamed to `…/orchestrator/`. Renaming only the source would have left the extension's own
  guidance unreachable.
- **`pi config` shows `orchestrator/index.ts`** where it showed `rpiv-core/index.ts`. No command,
  flag, setting key or behavior changed.
- **The rename exposed three guards that passed over nothing.** `check-no-decision-codes.mjs`,
  `check-unused-deps.mjs` and `check-file-sizes.mjs` each read a hard-coded path behind an `existsSync`;
  with the path stale, two of them exited 0 with their coverage silently reduced and the third blamed
  an innocent manifest. They now name the missing target and exit 1 (commit `f253dfbb`,
  ticket `.scratch/guard-target-paths/issues/01`). Any future rename gets a failure instead of a green
  run.
- **History keeps the old name.** `CHANGELOG` entries, `.scratch/` tickets and `0002` still say
  `rpiv-core`, because they record what was true when written. `0002`'s title is not rewritten;
  this ADR supersedes it in nothing, it only renames the directory `0002` refers to.
