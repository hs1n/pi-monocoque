# Changelog

All notable changes to `@hs1n/rpiv-subagent` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Initial package. An `Agent` tool with four PDCA roles — `plan`, `do`, `check`, `act` — that replaces the `@tintinweb/pi-subagents` dependency. Each call runs in an in-memory child session with the role's tool allowlist and role prompt; calls in one message run in parallel up to `maxConcurrency`; the model is `agents.<role>` → `defaults` in `models.json`, else the parent's.
