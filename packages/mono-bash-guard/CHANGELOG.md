# Changelog

All notable changes to `@hs1n/mono-bash-guard` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **The resume after a blocked `!` command goes through the turn scheduler** (`@hs1n/mono-turn-kit`, ADR-0025). The 200 ms wait for the output and the 30 min cap are the same. The scheduler sends the `mono-bash-guard-resume` message when the session is idle and no message is pending, in its priority order. The resume does not count toward the session budget of automatic turns. A user prompt that starts a run before the resume is sent drops the resume.

- **A config file that does not parse now blocks every push.** Before, a file with bad JSON or a non-object value gave the defaults, with `allowBranchPush: true`, and dropped custom `protectedBranches`. Now it gives the strict value: the guard stays on, `allowBranchPush` is `false` and the default branches are protected. One warning on stderr names the file. A missing file still gives the defaults.
- The config parser moved to `@hs1n/mono-guard-rules` (`parseBashGuardConfig`). `config.ts` only loads the file. The behaviour is the same.
- The `tool_call` hook narrows guarded calls with `isToolCallEventType` (`bash` / `edit` / `write`); behaviour is unchanged.

### Added

- `allowBranchPush` (default `true`): the model may run `git push <remote> <branch>` to a branch other than `main` / `master`. Set it to `false` to block every push again.
- `protectedBranches` (default `["main", "master"]`): `*` patterns a push may not reach; the remote's default branch is always protected too. The system-prompt guideline names the configured list.
- `autoContinue` (default `true`): after the guard blocks a bash command, the user can run that exact command with `!`. Once its output is in the session, the extension sends a `mono-bash-guard-resume` message with `triggerTurn`, so the agent goes on without another prompt. `!!` and other commands do not resume the agent.
- **First release.** The extension guards the main session with the same deny list that guards a `worker` child. One exception: by default it lets a push reach a branch that is not protected (`allowBranchPush`). It blocks `bash` commands such as a `git push` to a protected branch, `sudo`, `rm` outside the project root, a pipe into a shell and a command it cannot parse, plus `edit` / `write` paths outside the project root and inside `.git/`. It adds the rules to the system prompt, returns a block reason that tells the model what it hit, and reads `~/.config/mono-bash-guard/config.json` on each call.
