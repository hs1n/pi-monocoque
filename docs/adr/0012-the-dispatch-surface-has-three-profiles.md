# The dispatch surface has three profiles

On 2026-12-16 the fork added a third profile, `reviewer`, to `mono-subagent`. This record replaces
the rule in `packages/mono-subagent/docs/architecture.md` that the tool had two profiles and no
more.

## The context

`mono-subagent` had two profiles: `scout` (read-only) and `worker` (writes). The rule "two
profiles, no more" kept the tool small: a specialised job was a profile plus a task prompt, and
there were no named agents.

The review job did not fit either profile cleanly. `scout` could investigate and check claims, but
it could not run tests, and its prompt had no review report format. A parent that wanted a
severity-rated review had to explain the format in every `prompt`. `worker` could run tests, but it
could also change files, and every worker start asks for confirmation.

## The decision

Add `reviewer` as a third profile of the `Agent` tool:

- `reviewer` is read-only. It has the same tool allowlist, read-only bash guard, web tools and
  concurrency queue as `scout`. It cannot run tests or change files.
- Its own prompt defines the review job: review a diff, plan, design or claim; rate each finding
  by severity; give evidence for each finding; report what was verified and what was unchecked.
- `scout` stays the general investigator and verifies claims. `reviewer` owns the review report.
- `models.json` accepts `agents.reviewer`, and `defaults` applies to all three profiles.
- `confirmWorker` still applies to `worker` only. A `scout` or `reviewer` never asks.
  _(Superseded by [ADR-0017](0017-subagent-confirmation-is-opt-in-per-profile.md): any profile can
  be confirmed, and every profile defaults to `"allow"`.)_
- `maxConcurrency` applies to the read-only profiles. `scout` and `reviewer` share one limiter;
  `worker` keeps its own limiter of 1.

A specialised job is still a profile plus a task prompt. The profile count is now three, not an
open list. Another profile needs a new decision record.

## Consequences

- Existing `models.json` files keep working. An `agents` key that names no profile is still
  ignored. `defaults` now covers `reviewer` too.
- `maxConcurrency` now caps the total of running `scout` and `reviewer` children, not only scouts.
- A task that needs a test run still goes to `worker`, because the reviewer bash guard blocks test
  runners, linters and builds.
- The schema, the profile list and the prompt list must stay in sync. The existing checks fail to
  compile or fail tests on drift.
- `packages/rpiv-web-tools` is loaded by both read-only profiles, not only `scout`.
