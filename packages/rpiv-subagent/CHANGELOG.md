# Changelog

All notable changes to `@hs1n/rpiv-subagent` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Initial package. An `Agent` tool with four PDCA roles — `plan`, `do`, `check`, `act` — that replaces the `@tintinweb/pi-subagents` dependency. Each call runs in an in-memory child session with the role's tool allowlist and role prompt; calls in one message run in parallel up to `maxConcurrency`; the model is `agents.<role>` → `defaults` in `models.json`, else the parent's.
- `plan` and `check` load a bash guard: a `bash` command that is not on a read-only allowlist (read-only git subcommands, `ls`, `cat`, `grep`, `find` and similar) is blocked. Test runners are blocked too.
- An aborted call stops before it waits for a slot, loads resources, creates a session or calls the model. A call that is aborted while it waits for a slot leaves the queue and never starts.
- Waiting calls start in arrival order (FIFO), and a raised `maxConcurrency` starts more waiting calls at once.
- A child that stops at its output token limit (`stopReason: "length"`) returns an error result with the partial text, not a success.
