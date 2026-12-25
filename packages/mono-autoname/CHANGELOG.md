# Changelog

All notable changes to `@hs1n/mono-autoname` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **A slash prompt no longer names the session.** A first prompt such as `/skill:grilling …` was named from the unexpanded command; a prompt whose first word is a command (`/word`, no second `/`) is now skipped and the next prompt is used. A prompt that starts with a path, such as `/var/log/app.log shows a crash`, still names the session.

### Added

- **First release.** An unnamed session gets a short task title from its first prompt with one
  small side call to the session model (`pi.setSessionName`). Existing names are never
  overwritten, the call runs in the background, and a missing model or failed call falls back to
  the trimmed first prompt line. `~/.config/mono-autoname/config.json` accepts `enabled: false`.
