# Changelog

All notable changes to `@hs1n/mono-goal` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **Side-call plumbing now comes from `@hs1n/mono-sidecall`.** The runtime facade lookup, best-effort usage recording and judge prompt loader are shared with `rpiv-advisor` and `mono-subagent`; the local `sidecall.ts` is gone. Behaviour is unchanged, including the provider/model fallback chain and error messages.

### Added

- **Each judge call's usage is recorded in the parent session.** `judgeGoal` returns the response's `provider`, `model` and `usage` (also on aborted, error, empty and unreadable replies), and the extension calls `pi.appendUsage({ kind: "goal", ...report, note: "goal check: <goal>" })`, so the footer cost, session totals and the `/session` per-model breakdown count it. Best effort: a missing or throwing `appendUsage` never fails the check.
- **First release.** The `/goal` command sets a goal for the session; after each settled agent
  run a side model call checks the final assistant output against the goal. When the goal is not
  achieved yet, the extension sends a follow-up that continues the agent, up to 3 continuations
  by default (`maxTurns` in `~/.config/mono-goal/config.json`, or `/goal --max N`).
