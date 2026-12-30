# The guards stop mistakes, and every confirmed bypass of an enforced rule is fixed

## The context

`docs/security.md` § 1 says the guards stop **mistakes of the agent**. A hostile or
prompt-injected agent is out of scope, and no gate is a sandbox. On 2026-12-30 a probe of the
real guard functions found more than 30 bypasses. A guard allowed each command, but bash ran it
as a delete outside the root, a write into `.git/`, a push or any program. Examples: `GIT push`,
`find . -{delete,print}` in a read-only child, `true () (touch x); true`. Most of them are not
forms that a confused agent writes. The question was whether to fix them, since a hostile agent
is out of scope.

## The decision

**The scope does not change, and every confirmed bypass of an enforced rule is fixed.**

- **Confirmed** means a probe of the real function (`checkToolCall`, `checkReadOnlyCommand`)
  returns `ok: true` for the command. Reading the code is not enough, and a guess is not enough.
- **An enforced rule** is a row of `docs/security.md` § 3. A gap listed under "No control
  exists" is not a bypass: it is a known gap, with its own decision.
- **The fix has a test that fails on the old code.** The author runs the new test against the
  previous `rules.ts` or `bash-guard.ts` and records the result in the commit or the ticket.
- **Common forms must still pass.** Each fix adds allow tests for the nearby forms that an agent
  writes, such as `cd x && rm y` or `ls ./*.md`.
- A form that the guard cannot read is denied, not guessed. This is the existing rule ("the
  default for doubt is deny").

**A session started with no `.git` in `HOME` or a folder above it is no project.** A path that
passed only because it was inside the root is then denied. This came from the same review: such
a root made all of `HOME` deletable.

## Consequences

- A bypass found later goes into a ticket with its probe result, as in
  `.scratch/main-guard-bypasses/`. It is fixed by the same method.
- A deny list grows. Each new rule can deny a command that a user wanted, so each fix needs allow
  tests.
- The stance in § 1 stays true: a hostile agent can still use an interpreter, a project script or
  the desk file. Fixing bypasses does not make a guard a sandbox.
- From `HOME`, `rm` and edits of dotfiles are denied. Start Pi in a project folder.

## What is not decided

- A fuzz or corpus test that runs a large set of shell forms through both guards.
- Checks for `cp`, `mv` and `mkdir` outside the root.
