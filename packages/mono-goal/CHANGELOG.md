# Changelog

All notable changes to `@hs1n/mono-goal` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **First release.** The `/goal` command sets a goal for the session; after each settled agent
  run a side model call checks the final assistant output against the goal. When the goal is not
  achieved yet, the extension sends a follow-up that continues the agent, up to 3 continuations
  by default (`maxTurns` in `~/.config/mono-goal/config.json`, or `/goal --max N`).
