# `desk` in tmux

One place to see and answer what waits for you, from any pane: a count in the status line, a
popup to triage, and an optional pane that lists everything. Checked with tmux 3.4; popups need
tmux 3.2 or newer.

## 1. Put `desk` on your PATH

`desk` runs straight from this repo's source on Node 22.19 or newer (the CLI needs Node's type
stripping, 22.18+; Pi itself needs 22.19). Link it from your checkout — run from a checkout, not
from a copy under `node_modules`, where Node refuses to strip types:

```sh
mkdir -p ~/.local/bin
ln -sf "$PWD/packages/mono-desk-store/bin/desk.mjs" ~/.local/bin/desk   # run in the repo root
desk status          # prints nothing until there is something to show
```

tmux runs status commands with the tmux server's PATH, which may not have `~/.local/bin`, so the
config below uses the full path.

## 2. Add to `~/.tmux.conf`

```tmux
# Recount every 5 seconds.
set -g status-interval 5
# "! 2 to decide · 1 overdue · 1 blocked", or nothing when all clear.
set -g status-right '#(~/.local/bin/desk status --tmux) %H:%M'
set -g status-right-length 80

# prefix + D: answer open decisions in a popup.
bind D display-popup -E -w 80% -h 80% '~/.local/bin/desk triage'
# prefix + W: everything on the desk, redrawn when another session writes.
bind W display-popup -E -w 90% -h 90% '~/.local/bin/desk list --watch'
```

Then `tmux source-file ~/.tmux.conf`. `prefix + D` replaces tmux's default `choose-client`
binding; pick another key if you use that one. For a pane that stays open instead of a popup, run
`desk list --watch` in a window of its own.

## Commands

| Command | Does |
| --- | --- |
| `desk status [--tmux]` | Counts for a status line. Prints nothing when all clear, `desk ?` when the file cannot be read. Never creates the file. |
| `desk list [--all] [--watch]` | Open decisions and live workstreams. `--all` adds decided, withdrawn and done ones. `--watch` redraws when another session writes, and at least once a minute so overdue marks appear. |
| `desk triage` | Answers open decisions one by one: a number picks an option, other text is the answer, `s` skips, `w` withdraws, `q` quits. Answers are recorded as the user's. |
| `desk add <question> [--option …] [--context …] [--due <iso>] [--workstream …]` | Adds a decision by hand (source `cli`). `--due` must be ISO-8601, e.g. `2026-01-31T17:00:00Z`. |
| `desk ws <name> [--status …] [--next …] [--blocked-on …] [--owner …]` | Creates or updates a workstream. |

Every command takes `--db <path>` to use another file.

## Safety

Desk text comes from agents and, through them, from other people. `desk` strips control
characters, escape sequences and bidi overrides before it prints anything, and the status line
shows numbers only, because tmux reads `#[...]` and `#(...)` in a status command's output. Format
characters that hide text (zero-width, bidi marks, tag characters) are removed too.
