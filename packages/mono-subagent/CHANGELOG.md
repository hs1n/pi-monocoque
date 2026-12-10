# Changelog

All notable changes to `@hs1n/mono-subagent` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Initial package. An `Agent` tool with two profiles that replaces the `@tintinweb/pi-subagents` dependency. `scout` finds facts and checks claims (read-only, with web search when `@hs1n/rpiv-web-tools` is installed). `worker` makes changes and runs tests. Each call runs in an in-memory child session with the profile's tool allowlist and profile prompt. The model is `agents.<profile>` → `defaults` in `models.json`, else the parent's.
- `scout` loads a bash guard: a `bash` command that is not on a read-only allowlist (read-only git subcommands, `ls`, `cat`, `grep`, `find` and similar) is blocked. Test runners are blocked too.
- Scouts run in parallel, up to `maxConcurrency` (default 6). Workers run one at a time in their own queue, so two workers never change the working tree at the same time.
- Progress updates: a waiting call reports phase `queued` and the number of calls ahead of it, and a new update when that number changes. A running call reports phase `running`, its tool call count and its last 5 tool names. The final result has phase `done`, `error` or `aborted`.
- The `Agent` tool draws its call and result rows in the TUI (`render.ts`).
- At session start, if another extension's `Agent` tool shadows this one, the user sees an error that names the fix: `pi remove npm:@tintinweb/pi-subagents`.
- An aborted call stops before it waits for a slot, loads resources, creates a session or calls the model. A call that is aborted while it waits for a slot leaves the queue and never starts.
- Waiting calls start in arrival order (FIFO), and a raised `maxConcurrency` starts more waiting scouts at once.
- A child that stops at its output token limit (`stopReason: "length"`) returns an error result with the partial text, not a success.
