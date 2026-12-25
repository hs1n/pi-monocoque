# Changelog

All notable changes to `@hs1n/mono-timestamps` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **The label survives a resize when the first block has a Mermaid diagram.** Pi's Mermaid output depends on the width, so after a resize the first block's text changed and it lost its label. The first block is now remembered per width.
- **One label per message.** An assistant message with text on both sides of a tool call got two `[HH:mm]` labels; only its first text block is labelled now.

### Added

- **First release.** Shows `[HH:mm]` before persisted user and assistant text messages.
