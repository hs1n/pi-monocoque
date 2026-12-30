# The read-only bash guard keeps its own shell tokenizer

> **Update 2026-12-30.** The two tokenizers stay separate. The cost showed: one class of bypass
> (bash brace expansion, CR bytes) had to be fixed in both, in `04f74e3c` and `6fe54510`. A fix
> to one tokenizer now needs a probe of the other (ADR-0023).

## The context

The read-only allowlist guard for `scout` and `reviewer`
(`packages/mono-subagent/bash-guard.ts`) has its own shell tokenizer. The deny-list parser lives
in `packages/mono-guard-rules/rules.ts`. Both tokenize shell commands, which invites a merge, and
[ADR-0001](./0001-shared-family-behaviour-lives-in-library-packages.md) says genuinely shared
family behaviour goes into a library package. An architecture review proposed sharing the
tokenizer.

## The decision

Keep the two tokenizers separate. Share only `matchesOption` and `FIND_BLOCKED_OPTIONS` through
`@hs1n/mono-guard-rules`, which both guards now import. Writing this ADR changes no behaviour.

## Why

- The allowlist rejects every bare `$`, variable expansion, command substitution, redirect
  (except the harmless `>&1`, `>&2` and `>/dev/null` forms) and background job. The deny-list
  parser instead decodes quotes, escapes and ANSI-C strings, marks expansions dynamic with
  placeholders, and records redirects, heredocs, process substitutions and nested scripts as data
  to check later.
- Comment rules differ: the allowlist treats `#` as a comment at the start of any word; the
  deny-list parser treats it as a comment only before the first word of a command.
- The deny-list parser discards the redirect fd numeral (`2>&1` and `>&1` keep only the operator
  and target), so it cannot express the allowlist's harmless-fd rule unchanged.
- Merging would need allowlist-specific metadata or flags in the shared parser (fd-preserving
  redirects, background versus pipe subshell, whether a bare `$` was seen, comment policy) plus an
  allowlist-side reject pass. That is a rewrite of both contracts, with real risk to the
  read-only guarantee and to `packages/mono-subagent/bash-guard.test.ts`.

## Considered Options

- **A shared low-level lexer with metadata feeding both rule sets** — technically possible,
  rejected for now because it rewrites both contracts and risks the read-only guarantee.
- **Move the allowlist tokenizer into the library** — rejected: relocation, not sharing.
- **Share only option matching and the `find` blocked-option list** — chosen.

## Consequences

- Option matching and the `find` blocked-option list have one home. The tokenizers stay separate
  and must be kept in sync by hand.
- [ADR-0001](./0001-shared-family-behaviour-lives-in-library-packages.md) is satisfied: only the
  genuinely shared pieces moved to the library, and no sibling imports another sibling.
- This is the same kind of record as
  [ADR-0002](./0002-rpiv-core-registry-probe-stays-separate.md): two similar pieces that are
  deliberately not merged.
- Revisit if a shared metadata lexer becomes cheap or the allowlist's rules change.
