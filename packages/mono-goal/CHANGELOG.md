# Changelog

All notable changes to `@hs1n/mono-goal` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **The goal survives `/reload` and a resumed session.** It is saved in the desk file (`@hs1n/mono-desk-store`) under a desk workstream, with its verdicts, continuations, status and owner session. The session that owns it loads it at `session_start`. `/goal resume <workstream>` moves it to the current session; the old one stops at its next check. `--workstream <name>` names the workstream. The default is `<feature>/NN` for a `.scratch` ticket, else a slug of the title. A store error is a notice: the goal then works in this session only.

### Fixed

- **A judge timeout says so.** The 60 s limit reported `judge call aborted`, the same as a cancel; it now reports `judge call timed out after 60s`.
- **Only the user's own input defuses a queued continuation.** A user message sent by another extension (`sendUserMessage`) no longer marks the goal continuation as stale.
- **A late continuation no longer revives a finished goal.** Pi defers a continuation sent from `agent_settled` until input the user gave during the check has run; it could then arrive after the goal was achieved, cleared or replaced and tell the agent to keep going. Such a continuation is now replaced by a note not to act on it.
- **A hung judge call cannot stall the session.** It is aborted after 60 s; until then Pi deferred every prompt and command, `/goal off` included.
- **The judged output is data.** It is sent inside `<assistant_output>` tags and the judge prompt says to ignore instructions in it; the judge's reason is cut to one line of at most 200 characters before it reaches the agent.

### Changed

- **Breaking: the judge needs its own model and judges each criterion.** Set `judgeModel` (`provider/id`, not the session model) in `~/.config/mono-goal/config.json`. Without it, judgment criteria are `unknown` and the goal becomes `blocked`: no continuation is sent and no turn is used. The judge reads the run's tool calls and results. It gives each criterion `pass`, `fail` or `unknown`, or `keep` to reuse the last verdict when the run has no new evidence. A pass that turns into a fail is reported as a regression. The continuation names only the criteria the agent can fix.
- **Side-call plumbing now comes from `@hs1n/mono-sidecall`.** The runtime facade lookup, best-effort usage recording and judge prompt loader are shared with `rpiv-advisor` and `mono-subagent`; the local `sidecall.ts` is gone. Behaviour is unchanged, including the provider/model fallback chain and error messages.

### Added

- **A goal is a title plus criteria.** `/goal <title> | <criterion> | …` gives the criteria inline; a literal `|` goes inside backticks. `/goal --ticket <path>` reads the `- [ ]` lines of a ticket. A criterion that ends in ``check: `<cmd>` `` is a command criterion.
- **Each judge call's usage is recorded in the parent session.** `judgeGoal` returns the response's `provider`, `model` and `usage` (also on aborted, error, empty and unreadable replies), and the extension calls `pi.appendUsage({ kind: "goal", ...report, note: "goal check: <goal>" })`, so the footer cost, session totals and the `/session` per-model breakdown count it. Best effort: a missing or throwing `appendUsage` never fails the check.
- **First release.** The `/goal` command sets a goal for the session; after each settled agent
  run a side model call checks the final assistant output against the goal. When the goal is not
  achieved yet, the extension sends a follow-up that continues the agent, up to 3 continuations
  by default (`maxTurns` in `~/.config/mono-goal/config.json`, or `/goal --max N`).
