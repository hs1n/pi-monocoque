# Subagent confirmation is opt-in per profile

> **Update 2026-12-30.** An unknown `confirm` value, such as `"Ask"`, now gives `"ask"` for that
> profile, with one warning. Before, it gave `"allow"`. A typo of `"ask"` or `"deny"` thus no
> longer starts a child unasked. An absent value still gives `"allow"`. The first present value in
> the precedence decides: an unknown value does not fall through to a later key. The text below is
> the original record.

`mono-subagent` asked before every `worker` start by default (`confirmWorker: "ask"`), and a
`scout` or `reviewer` never asked. This record changes the default so that no profile asks, and
makes asking an opt-in setting for each profile.

## The context

Subagents are a normal part of how this repo works: the root `AGENTS.md` tells the agent
to dispatch one without asking the user first. A confirmation dialog on every dispatch only adds a
click, and in `pi -p`, json or RPC mode it turns the dispatch into an error. A session-scoped "Yes,
for this session" answer helps only inside one interactive session.

ADR-0012 fixed `confirmWorker` to `worker` only, because a `scout` or `reviewer` cannot write.
That reasoning still holds for the guard, but it does not say which profile the user may want to
confirm: a read-only dispatch still spends tokens and time.

## The decision

- Every profile defaults to no question: `confirm` resolves to `"allow"` when unset or invalid.
- `models.json` `confirm` takes a mode (`"ask"` | `"allow"` | `"deny"`) for every profile, or an
  object with `scout`, `reviewer` and `worker` whose keys are each resolved on their own.
- Precedence per profile: `confirm.<profile>` → the legacy `confirmWorker` (worker only) → a bare
  string `confirm` → `"allow"`.
- `confirmWorker` stays readable as the legacy key for `worker`. An explicit `"deny"` or `"ask"` in
  an existing file must not be dropped silently by the default flip.
- The confirmation dialog, its "Yes, for this session" answer and the session notice are per
  profile. A session answer for one profile does not allow another asking profile.
- The confirmation still runs before the profile's limiter, and `"ask"` without an interactive UI
  is still an error result, never a silent allow.

## Consequences

- A `worker` starts without a dialog on a fresh config. The worker guard stays the only automatic
  net, and it is a deny list, not a sandbox.
- An existing `models.json` with `confirmWorker: "ask"` or `"deny"` keeps its behavior; one with
  `confirmWorker: "allow"` now matches the default.
- The confirmation tests and docs describe a per-profile dialog and a per-profile session answer.
- ADR-0012's rule that only `worker` can be confirmed no longer holds; this record replaces it.
