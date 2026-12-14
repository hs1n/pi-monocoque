# 02: Name the fixed-depth path assumption in a test

**What to build:** A reader who breaks the level count `paths.ts` or `siblings.ts` walks sees a failure
that says so. Both walks are fixed and fail-soft — three `dirname` levels and four `..` segments —
so a file that moves one level up resolves a directory that is not there and the code carries on.
Other tests already fail when that happens, but each fails on its own subject, so the cause has to
be inferred from six unrelated names.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `paths.test.ts` asserts that `PACKAGE_ROOT` holds a `package.json` named `@hs1n/rpiv-pi`.
- [x] `paths.test.ts` asserts that `BUNDLED_SKILLS_DIR` exists and that every name `BUNDLED_SKILL_NAMES` enumerated is a directory inside it.
- [x] Both assertions carry a message naming the resolved path, so the broken level count is visible in the failure.
- [x] `siblings.ts`'s four-level walk is left to `siblings.test.ts`, which already fails on it with a message that names the spec it could not resolve.

## Comments

The assumption was checked by breaking it rather than by reading the code:

- `paths.ts`, three `dirname` levels cut to two: 5 test files, 6 tests fail (`pipeline-pointer`,
  `brief-dirs`, `models-config-validate`, `rpiv-models-args`, `session-hooks`). Every failure is
  about its own subject — "warns when a higher-precedence copy shadows a bundled skill" — and none
  says the path is wrong.
- `siblings.ts`, four `..` segments cut to three: `siblings.test.ts` fails 2 tests, and its
  assertion message already prints the spec that did not resolve, so that walk needs no new test.

So the depth was already covered by accident. What was missing was the diagnosis, which is what the
two added assertions supply. Their failure output after the same break:

```
AssertionError: no package.json at PACKAGE_ROOT=…/packages/rpiv-pi/extensions: expected false to be true
AssertionError: missing …/packages/rpiv-pi/extensions/skills: expected false to be true
```

`docs/adr/0007` explains why the depth must not change; this ticket is the executable half of it.
