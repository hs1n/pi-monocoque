# Overlay and `/todos` display

How
[`@hs1n/rpiv-todo`](https://github.com/hs1n/pi-monocoque/tree/main/packages/rpiv-todo)
renders the task list — when the overlay appears, what each glyph means, and how
overflow is trimmed.

## When the overlay exists

The widget is mounted above the Pi editor under the key `rpiv-todos`.

| Stage | Condition |
| --- | --- |
| Created | At the first session start that has a UI. A headless session never creates it. |
| Registered | Only while at least one overlay-visible task exists. The widget unregisters itself when the list empties, and re-registers when a task reappears. |
| Bound | Only the foreground session's overlay is refreshed. A detached or child session has its own task state and never rebinds or repaints the foreground panel. |
| Disposed | On the foreground session's shutdown. A child session shutting down leaves the overlay alone. |

Task state is partitioned by session id, so parallel sessions cannot read or
overwrite each other's lists. Nothing is written to disk: on session start,
compaction, and session-tree changes, the list is rebuilt by walking the branch
and taking the last saved snapshot, which replaces the whole list
(last-write-wins). See [tool-schema.md](./tool-schema.md#persistence) for where
snapshots are saved.

## Anatomy of a row

```
 ● Todos (2/5)
 ├─ ✓ Create DemoTodo domain entity
 ├─ ✓ Create IDemoTodoRepository interface
 ├─ ▸ Create DemoTodoRepository (creating the repository)
 ├─ ○ Register DI bindings
 └─ ○ Add integration tests
```

- **Heading** — `● Todos (done/total)` in the accent color while any task is
  `pending` or `in_progress`; `○ Todos (done/total)` dimmed once everything is
  completed. The count covers the whole list: a completed row hidden when the next run starts
  still counts as done.
- **Decision badge** — when tasks wait for the user, the heading adds
  `! N to decide · /todos triage` in the warning color, also while collapsed.
- **Glyphs** — `○` pending, `▸` in_progress, `✓` completed, `✗` deleted, and
  `!` (bold, warning color) for a task whose decision is open; its subject is in
  the warning color and its question follows dim as `— <question>`. Once
  answered, a task that is not completed yet shows the answer dim as `→ <answer>`.
  `▸` is the same mark the subagent overview uses for a running dispatch.
  Completed and deleted subjects render dim and struck through.
- **activeForm** — appended dim in parentheses, only while the task is
  `in_progress`.
- **Dependencies** — appended as `⛓ #1,#2` when the task has a `blockedBy` set.
- **`#id` prefix** — shown on every row only when at least one visible task
  carries a `blockedBy`. Without a `⛓ #N` anywhere, the per-row ids have nothing
  to point at, so they are omitted.
- **Prefixes** — `├─` on each row, `└─` on the last one. A blank spacer line is
  always appended below the panel so it is not flush against the input box.
- **Left margin** — every panel line starts with one space. Pi gives array-form
  widgets the same left column (`Text` with `paddingX = 1`), so this panel lines
  up with the sibling overview widget when both are shown.

Rows longer than the terminal width are truncated with `…`.

## Overflow

The content-row budget is `maxWidgetLines` (default `12`), and the heading counts
against it. When there are more tasks than fit:

1. one row is reserved for the summary line;
2. completed tasks are dropped first, newest first — the oldest completed rows
   are the last completed rows to go;
3. if the unfinished tasks alone still overflow, the tail of that list is
   truncated;
4. the last row becomes `+N more (X completed, Y pending)`.

Use Pi's tool-output expansion shortcut (`ctrl+o` by default) to expand the
widget and show every task. Collapsing Pi's tool output reapplies the configured
row budget. Unfinished work is therefore the last thing to disappear in the
compact view. See [configuration.md](./configuration.md#maxwidgetlines) for the
budget's floor and reload semantics.

## Completed tasks fading out

A completed task stays on screen for the remainder of the turn in which it was
completed. At the start of the next agent turn, every completed row that has
already been displayed is hidden from later renders. Reloading or compacting the
session resets that tracking, so a fresh session shows the full list again.

## Collapsing

Press `ctrl+shift+t` to collapse the panel to two lines — the heading plus a dim
`└─ ctrl+shift+t to expand` hint — and again to expand it. The hint always shows
the currently configured key.

Rebind or disable the shortcut with the `collapseKey` option; see
[configuration.md](./configuration.md#collapsekey). If the shortcut is set to
`"off"` while the panel is collapsed, the hint becomes a static `collapsed`
label rather than advertising an unbindable key.

## `/todos`

`/todos` prints the whole list grouped by status, independent of the overlay's
row budget and auto-hiding:

```
! 1 to decide · 2/7 completed · 1 in progress · 3 pending
── ! Needs your decision ──
  ! #6 Wire up the HTTP endpoint
      ? REST or GraphQL?
      options: REST | GraphQL
── Pending ──
  ○ #4 Register DI bindings
  ○ #5 Add integration tests    ⛓ #4
  ○ #7 Update the API docs
── In Progress ──
  ▸ #3 Create DemoTodoRepository (creating the repository)
── Completed ──
  ✓ #1 Create DemoTodo domain entity
  ✓ #2 Create IDemoTodoRepository interface
Run /todos triage to answer.
```

The header omits any count that is zero. Sections appear only when they have
tasks. Tombstoned tasks are never listed. A task that waits for the user is shown
and counted only in the decision section, not again under its status. An answered task shows
its answer after the row (`→ Postgres`).

## `/todos triage`

`/todos triage` (completed by Tab) walks the open decisions in id order. Each
step is a select dialog titled `! Decision 1/3 · #6 <subject>` with the question
below it, offering the suggested answers, `✎ Type my own answer…` (a text input)
and `↷ Skip for now`. Esc stops the walk; answers already given stay.

Each answer goes through the reducer and is persisted as a state entry, so it
survives `/reload` and compaction. A task the agent changed while the dialog was
open (answered in chat, deleted) is skipped. When at least one answer was given,
the overlay refreshes and the agent gets one `rpiv-todo-triage` message —
`The user answered open todo decisions: - #6 … → REST` — that starts a turn when
the agent is idle, at once or after the running turn. With nothing open it says
`No todo is waiting for your decision.`

When a run ends with decisions open, or a session resumes with them, the
extension also notifies `! 2 todos need your decision — run /todos triage`, once
per set of open decisions.

- With no tasks: `No todos yet. Ask the agent to add some!`
- In a non-interactive session: `/todos requires interactive mode`
