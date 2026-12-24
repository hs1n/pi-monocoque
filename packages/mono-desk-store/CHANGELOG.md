# Changelog

All notable changes to `@hs1n/mono-desk-store` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **First release.** A local SQLite store (Node's built-in `node:sqlite`, no third-party dependency) for two lists that every Pi session on the machine shares: decisions that wait for the user (question, options, source, requester, context, due date, workstream; answered by `user` or `agent`, or withdrawn) and workstreams (unique name, owner, status, next step, blocked on). `openDesk()` creates or migrates `~/.local/share/mono-desk/desk.db` (or `$XDG_DATA_HOME/mono-desk/desk.db`) in WAL mode with a busy timeout, so several processes can write at once.
- **`desk` CLI for tmux** (`bin/desk.mjs`, run from source with no build step). `desk status --tmux` puts `! N to decide · N overdue · N blocked` in the status line (numbers only, never creates the file); `desk triage` answers open decisions in a `display-popup`; `desk list --watch` redraws when another session writes; `desk add` and `desk ws` write by hand. All printed text has control and bidi characters removed. See `docs/tmux.md`.
- **Hardening.** Answer and withdraw update only an open decision and fail if another process closed it first; creating a workstream and migrating a new desk are safe when several processes do it at once. Text fields and the option count are capped (`LIMITS`), due dates must be ISO-8601 and are stored as UTC, and every open sets the folder to `0700` and the database files to `0600`. `clean()` also removes zero-width, bidi-mark and tag characters. `desk triage` releases stdin when it ends, so a tmux popup closes; `desk list --watch` redraws once a minute and survives a busy lock.
- **Sessions, jump and color.** Migration 2 adds a `sessions` table (role, working/idle, tmux pane, heartbeat). `desk sessions` lists live sessions; `desk jump` switches tmux to one by number or role; triage names the asking session by role and `g` jumps to it; `list` gains a Sessions section and never prints a session id. Output is colored on a terminal (`NO_COLOR` / `FORCE_COLOR` respected), the status line uses badges with their own background, and popups have a header.
- **Open and notices.** `desk open [<role> [<dir>]]` starts `pi` as a role in a new tmux window, the role passed as `PI_DESK_ROLE` and never through a shell, or goes to that role if it runs. `desk status --notify`, run from the status line, shows new and overdue decisions in every tmux client once: migration 3 adds `notified_at` / `overdue_notified_at`, and `claimNotifications` claims each with a conditional update. Notices hold who asked and the question, not the context, and double `#`.
- **Orphans and retention.** Triage and `list` mark, in red, an open decision whose asking Pi session no longer runs, since its answer reaches no one, and name who to tell. `prune(days)` / `desk prune [--days N]` deletes decided and withdrawn decisions and done workstreams unchanged for 30 days; it also runs on each Pi session start. Connections set `secure_delete`, and a prune checkpoints the WAL.
- **Wrap and brief.** Migration 4 adds `marks`. `desk wrap` sets the `wrap` mark, which every running Pi session answers; `desk brief [--since] [--pause]` shows, since the wrap-up, open decisions (overdue first, overnight ones tagged `new`), what was answered, each live workstream blocked-first with its next step, and which workstreams to start.
