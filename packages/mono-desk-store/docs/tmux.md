# `desk` in tmux

One place to see and answer what waits for you, from any pane: a count in the status line, a
popup to triage, and an optional pane that lists everything. Checked with tmux 3.4; popups need
tmux 3.2 or newer.

## Set up

In Pi, run:

```
/desk setup
```

It shows the exact change and asks first. Then it:

- links `~/.local/bin/desk` to this repo's `bin/desk.mjs`;
- adds a managed block to your tmux config (`~/.tmux.conf`, or the XDG `tmux/tmux.conf` when only
  that exists), with a `.bak` backup;
- reloads tmux when Pi runs inside it.

Without Pi, run the same from a checkout: `node packages/mono-desk-store/bin/desk.mjs setup`
(`--yes` skips the question). Run it again at any time: it replaces only its own block.
`/desk setup remove` (or `desk setup --remove`) takes the link and the block out; the desk data
stays.

The block looks like this, with full paths, because tmux runs status commands with the tmux
server's PATH:

```tmux
# >>> mono-desk (managed by `desk setup`; remove with `desk setup --remove`) >>>
set -g status-interval 5
set -g status-right '#(/home/you/.local/bin/desk status --tmux) %H:%M %d-%b-%y'
set -g status-right-length 80
bind D display-popup -E -w 80% -h 80% '/home/you/.local/bin/desk triage'
bind W display-popup -E -w 90% -h 90% '/home/you/.local/bin/desk list --watch'
# <<< mono-desk <<<
```

Setup never overrides what you set yourself. If your config already sets `status-right` or
`status-interval`, or binds `prefix + D` or `prefix + W`, that line is left out and setup tells you
what to add by hand. Choose other keys with `desk setup --triage-key T --list-key M-w`.
`prefix + D` replaces tmux's default `choose-client`. For a pane that stays open instead of a
popup, run `desk list --watch` in a window of its own.

`desk` runs straight from this repo's source on Node 22.18 or newer (the CLI needs Node's type
stripping; Pi itself needs 22.19). It must run from a checkout, not from a copy under
`node_modules`, where Node refuses to strip types; setup warns when that is the case.

## Commands

| Command | Does |
| --- | --- |
| `desk status [--tmux]` | Counts for a status line. Prints nothing when all clear, `desk ?` when the file cannot be read. Never creates the file. |
| `desk list [--all] [--watch]` | Open decisions and live workstreams. `--all` adds decided, withdrawn and done ones. `--watch` redraws when another session writes, and at least once a minute so overdue marks appear. |
| `desk triage` | Answers open decisions one by one: a number picks an option, other text is the answer, `s` skips, `w` withdraws, `q` quits. Answers are recorded as the user's. |
| `desk add <question> [--option …] [--context …] [--due <iso>] [--workstream …]` | Adds a decision by hand (source `cli`). `--due` must be ISO-8601, e.g. `2026-01-31T17:00:00Z`. |
| `desk ws <name> [--status …] [--next …] [--blocked-on …] [--owner …]` | Creates or updates a workstream. |

| `desk setup [--yes] [--triage-key K] [--list-key K] [--remove]` | Links the CLI and adds the tmux block, after asking (see above). |

Every command but `setup` takes `--db <path>` to use another file.

## Safety

Desk text comes from agents and, through them, from other people. `desk` strips control
characters, escape sequences and bidi overrides before it prints anything, and the status line
shows numbers only, because tmux reads `#[...]` and `#(...)` in a status command's output. Format
characters that hide text (zero-width, bidi marks, tag characters) are removed too.
