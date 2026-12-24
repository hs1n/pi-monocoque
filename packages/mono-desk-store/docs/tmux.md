# `desk` in tmux

One place to see and answer what waits for you, from any pane: badges in the status line, a
popup to triage, a popup to jump to any Pi session, pane titles that say which session is which,
and an optional pane that lists everything. Checked with tmux 3.4; popups need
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
set -g status-right '#(/home/you/.local/bin/desk status --tmux --notify --triage-key D) %H:%M %d-%b-%y'
set -g status-right-length 80
set -g pane-border-status top
set -g pane-border-format '#{?#{m:*! *,#{pane_title}},#[fg=yellow#,bold],#{?#{m:*· working*,#{pane_title}},#[fg=green],}}#{pane_index} #{pane_title}#[default]'
bind D display-popup -E -w 72% -h 60% '/home/you/.local/bin/desk triage'
bind W display-popup -E -w 85% -h 80% '/home/you/.local/bin/desk list --watch'
bind S display-popup -E -w 60% -h 40% '/home/you/.local/bin/desk jump'
bind N display-popup -E -d '#{pane_current_path}' -w 60% -h 30% '/home/you/.local/bin/desk open'
bind B display-popup -E -w 80% -h 80% '/home/you/.local/bin/desk brief --pause'
# <<< mono-desk <<<
```

Setup never overrides what you set yourself. If your config already sets `status-right`,
`status-interval`, `pane-border-status` or `pane-border-format`, or binds `prefix + D`, `W`, `S`,
`N` or `B`, that line is left out and setup tells you what to add by hand. Choose other keys with
`desk setup --triage-key T --list-key M-w --jump-key M-s --open-key M-n --brief-key M-b`.
`prefix + D` replaces tmux's default `choose-client`. For a pane that stays open instead of a
popup, run `desk list --watch` in a window of its own.

`desk` runs straight from this repo's source on Node 22.18 or newer (the CLI needs Node's type
stripping; Pi itself needs 22.19). It must run from a checkout, not from a copy under
`node_modules`, where Node refuses to strip types; setup warns when that is the case.

## Who is who

Each Pi session with `mono-desk` reports itself on the desk and titles its terminal; tmux shows
that title on the pane border:

```
─0 pi:front · idle · ! 2 to decide────┬─1 pi:api · working───────────
```

A pane waiting on you is bold yellow, a working one green. The role is, in order: `/desk role
<name>`, `$PI_DESK_ROLE`, the Pi session name, the directory name. `prefix + S` lists the
sessions (`● working`, `○ idle`, what each waits on) and jumps to one by number or role; in
triage, `g` jumps to the session that asked.

## Open a session

`prefix + N` asks for a role and, optionally, a directory (`api ~/work/api`; the default is the
directory of the pane you were in), then starts `pi` in a new tmux window named after the role,
with `PI_DESK_ROLE` set. If that role already runs, it goes to it instead: one window per role.
`pi` must be on the PATH of your tmux server. `desk open api ~/work/api` does the same from a
shell inside tmux.

## Notices

The status line runs `desk status --notify` every few seconds. When a new decision arrives, every
attached tmux client shows it for 8 seconds:

```
! api for Alice asks: Postgres or SQLite for the API?  ·  prefix + D to answer
```

Several at once read `! 3 new to decide (api, front)`. When an open decision passes its due time,
it is announced once more (`overdue: …`). Each decision is announced once in all, however many
clients or status lines run: the claim is a conditional update on the desk. A notice holds who
asked and the question, never the context. Decisions open before you upgrade are not announced.

## End and start of the day

**Evening: `/desk wrap`** (in any Pi session) or `desk wrap` (in a shell). After you confirm, every
running session gets, within a few seconds, a message asking its agent to stop starting new work,
record its workstream with `track` (status, the first concrete step for tomorrow, who it waits
on), mention uncommitted changes, and list its open decisions, which go stale when the session
ends tonight. Sessions started after the wrap-up are not asked. Then end your sessions.

**Morning: `prefix + B`** (`desk brief`) shows, since the wrap-up (or the last 24 hours):

- **To decide**: open decisions, overdue first; ones that arrived overnight are tagged `new`, and
  ones whose session is gone are red.
- **Answered since**: what you or an agent answered.
- **Where you left off**: each live workstream, blocked first, with its next step and blocker; one
  not updated since the wrap-up says so.
- **Sessions**: what runs, and which workstreams to start with `prefix + N`.

## When the asker is gone

A session watches only its own open decisions, and only while it runs. If it ended before you
answered, triage says so in red: *the session that asked is not running: an answer here reaches
no one*, with who to tell yourself (the requester) or `w` to withdraw. `list` shows that asker in
red too. Resuming the session later does not deliver an answer given meanwhile.

## Look

Output is colored when it goes to a terminal: bold questions, a yellow `!` for what waits on you,
red for overdue and blocked, green for working and answered, dim for details. `NO_COLOR` turns it
off, `FORCE_COLOR` turns it on for a pipe. The status line uses badges with their own background,
so they read on any tmux theme.

## Commands

| Command | Does |
| --- | --- |
| `desk status [--tmux] [--notify [--triage-key K]]` | Counts for a status line. Prints nothing when all clear, `desk ?` when the file cannot be read. Never creates the file. `--notify` also shows new and overdue decisions in every tmux client (see Notices). |
| `desk list [--all] [--watch]` | Open decisions and live workstreams. `--all` adds decided, withdrawn and done ones. `--watch` redraws when another session writes, and at least once a minute so overdue marks appear. |
| `desk triage` | Answers open decisions one by one: a number picks an option, other text is the answer, `s` skips, `w` withdraws, `g` jumps to the session that asked, `q` quits. Answers and withdrawals are recorded as the user's. |
| `desk add <question> [--option …] [--context …] [--due <iso>] [--workstream …]` | Adds a decision by hand (source `cli`). `--due` must be ISO-8601, e.g. `2026-01-31T17:00:00Z`. |
| `desk ws <name> [--status …] [--next …] [--blocked-on …] [--owner …]` | Creates or updates a workstream. |
| `desk sessions` | The Pi sessions on this machine: role, working or idle, what each waits on, its directory. |
| `desk jump [<n>\|<role>]` | Switches tmux to a session's pane; asks when no target is given. |
| `desk open [<role> [<dir>]]` | Starts `pi` as `<role>` in a new tmux window, or goes to it if it runs; asks when no role is given. |
| `desk wrap` | Asks every running Pi session to record where its work stands, for tomorrow. |
| `desk brief [--since <iso>] [--pause]` | The morning view since the last wrap-up (see above). `--pause` waits for enter, for a popup. |
| `desk prune [--days N]` | Deletes decided and withdrawn decisions, and done workstreams, unchanged for N days (default 30). Runs on its own with 30 days whenever a Pi session starts. |
| `desk setup [--yes] [--triage-key K] [--list-key K] [--jump-key K] [--open-key K] [--brief-key K] [--remove]` | Links the CLI and adds the tmux block, after asking (see above). |

Every command but `setup` takes `--db <path>` to use another file.

## Safety

Desk text comes from agents and, through them, from other people. `desk` strips control
characters, escape sequences and bidi overrides before it prints anything, and the status line
shows numbers only, because tmux reads `#[...]` and `#(...)` in a status command's output. Pane
titles hold only a role (letters, digits, `.`, `_`, `-`), a status and a count. Session ids are
never printed. Format characters that hide text (zero-width, bidi marks, tag characters) are
removed too. A notice doubles `#`, because tmux expands formats in a message. Closed work is deleted after 30
days with SQLite's `secure_delete`, so its text does not linger in free pages; a WAL checkpoint
follows, which clears the copies in the WAL unless another connection is reading at that moment. `desk open` passes
the role as an environment variable and the directory as an argument: neither enters the shell
command tmux runs, which is the fixed word `pi`.
