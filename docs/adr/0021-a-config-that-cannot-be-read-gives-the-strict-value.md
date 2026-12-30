# A config file that cannot be read gives the strict value

## The context

Each sibling reads its settings from a JSON file under `~/.config/<package>/`. Before
2026-12-30, a file that did not parse gave the defaults. Some defaults are the loose value. A
bad `mono-bash-guard` config gave `allowBranchPush: true`, and an unknown `confirm` value in
`mono-subagent` gave `"allow"`. Thus a typo turned a gate off, with no message.

## The decision

**A file that exists but cannot be read gives the strict value of each setting.** "Cannot be
read" means bad JSON, or a value that is not an object.

- The strict value is the one that asks, blocks or limits more. Examples: `allowBranchPush:
  false`, `confirm: "ask"`, the default limits of `mono-goal` and `mono-loop`.
- A missing file is not an error. It gives the documented defaults, which can be the loose
  value (`allowBranchPush: true` with no file).
- **One warning for each version of the file.** The warning names the file, the bad value and
  the value now in use. A version is the path with its mtime, so a fixed file warns again only
  if it breaks again.
- In a file that parses, each key falls back on its own, to its documented default. One bad key
  does not reset the other keys. That default can be the loose value: a non-boolean
  `allowBranchPush` gives `true`. An unknown `confirm` value is the exception: it gives `"ask"`.

The rule is applied in `mono-guard-rules/bash-guard-config.ts` (`STRICT_BASH_GUARD_CONFIG`),
`mono-bash-guard/config.ts`, `mono-goal/config.ts` and `mono-subagent/config.ts`
(`configIsUnusable`). A new sibling with settings follows it.

## Consequences

- A typo in a config file can block a push or add a question, until the user fixes the file.
  The warning says which file to fix.
- A library such as `mono-guard-rules` keeps no state. So each caller keeps its own warn-once
  set, and two siblings that read one bad file each warn once.
- The tests that check a warning use file mtimes. A file system with coarse times can make them
  flaky.

## What is not decided

- Whether a bad value of a gate key, such as a non-boolean `allowBranchPush`, should give the
  strict value too. Today it gives the documented default.

- Whether a missing file should also give the strict value for a gate. Today it gives the
  documented defaults, so a new install works with no config.
- A shared helper for the warn-once set. Today each package has its own small copy.
