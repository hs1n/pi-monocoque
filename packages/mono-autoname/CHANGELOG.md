# Changelog

All notable changes to `@hs1n/mono-autoname` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **Better titles.** The first prompt is now quoted in the title request with "do not answer it": sent bare, a model often answered the prompt, and the answer ("Sure, let me look…") became the title. The title prompt has examples, and the reply budget is 256 tokens so a model that reasons first is not cut off into the fallback.
- **A prompt that says little waits for its run.** `繼續`, `look at this` or `看一下這個 bug` alone named nothing useful; such a prompt is now named when its run ends, from the prompt and the start of the assistant's reply.
- **A slash prompt no longer names the session.** A first prompt such as `/skill:grilling …` was named from the unexpanded command; a prompt whose first word is a command (`/word`, no second `/`) is now skipped and the next prompt is used. A prompt that starts with a path, such as `/var/log/app.log shows a crash`, still names the session.

### Added

- **First release.** An unnamed session gets a short task title from its first prompt with one
  small side call to the session model (`pi.setSessionName`). Existing names are never
  overwritten, the call runs in the background, and a missing model or failed call falls back to
  the trimmed first prompt line. `~/.config/mono-autoname/config.json` accepts `enabled: false`.
