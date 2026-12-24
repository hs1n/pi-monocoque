# Changelog

All notable changes to `@hs1n/mono-desk` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **First release.** The `desk` tool, on the shared local desk of `@hs1n/mono-desk-store`: `ask` raises a decision for the user (tagged with the session), `answer` records an answer the user gave in the conversation (marked as recorded by an agent), `withdraw` closes a decision the same session raised, `get` and `list` read the desk (marked as data, control characters removed), `track` creates or updates a workstream. A watcher checks the desk every 3 seconds and, when the user answers or withdraws a decision the foreground session raised — from tmux or any session — sends one follow-up that starts the next turn.
- **Guards against cross-session answers.** `answer` and `withdraw` work only on decisions the calling session raised, so an agent in one session cannot settle another's question and start a turn there. The model sees `from: this session` / `another Pi session`, never a session id. `list` shows at most 30 decisions and 30 workstreams. The follow-up carries the data note and quotes questions and answers as JSON strings. The watcher opens the desk on each tick, so a desk that could not be opened at session start is picked up later.
- **`/desk` command.** `/desk` shows the desk; `/desk setup` runs the store's tmux setup behind a confirm dialog that shows the exact change, with no need to find the repo checkout; `/desk setup remove` undoes it.
- **Presence.** The foreground session registers on the desk with its role, working/idle status and tmux pane, heartbeats, and titles its terminal `pi:<role> · <status>[ · ! N to decide]`, which tmux shows on the pane border. `/desk role <name>` names it (else `PI_DESK_ROLE`, the session name, the directory). `/desk` lists the sessions, and the tool names other sessions by role, never by id.
- **Open and notices.** Re-run `/desk setup` to get `prefix + N`, which opens a Pi session by role in its own tmux window, and status-line notices for new and overdue decisions.
- **Retention.** Each session start prunes closed decisions and done workstreams older than 30 days from the desk.
- **Wrap-up.** `/desk wrap` (after confirming) asks every running session, through the desk, to record its workstream with `track`, note uncommitted changes and list its open decisions; sessions started later are not asked.
