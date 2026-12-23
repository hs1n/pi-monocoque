# Changelog

All notable changes to `@hs1n/mono-bash-guard` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- The `tool_call` hook narrows guarded calls with `isToolCallEventType` (`bash` / `edit` / `write`); behaviour is unchanged.

### Added

- **First release.** The extension guards the main session with the same deny list that guards a `worker` child. It blocks `bash` commands such as `git push`, `sudo`, `rm` outside the project root, a pipe into a shell and a command it cannot parse, plus `edit` / `write` paths outside the project root and inside `.git/`. It adds the rules to the system prompt, returns a block reason that tells the model what it hit, and reads `~/.config/mono-bash-guard/config.json` on each call.
