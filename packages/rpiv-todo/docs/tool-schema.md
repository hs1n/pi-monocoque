# `todo` tool reference

Complete parameter schema, status machine, response envelope, and error strings
for the `todo` tool registered by
[`@hs1n/rpiv-todo`](https://github.com/hs1n/pi-monocoque/tree/main/packages/rpiv-todo).

## Actions

| Action | Required params | What it does |
| --- | --- | --- |
| `create` | `subject` | Adds a task in `pending`, assigns the next id. |
| `update` | `id` + at least one mutable field | Changes status, fields, or dependencies. |
| `list` | — | Returns all tasks, optionally filtered by `status`. |
| `get` | `id` | Returns one task with its `blockedBy` and reverse `blocks` edges. |
| `delete` | `id` | Tombstones the task (`status: "deleted"`); it is not removed. |
| `clear` | — | Drops every task and resets the id counter to `1`. |

The tool declares host annotations `{ readOnlyHint: false, destructiveHint: true, openWorldHint: false }`
(delete and clear remove tasks; the tool touches no external world).

## Parameters

```ts
todo({
  action: "create" | "update" | "list" | "get" | "delete" | "clear",

  // create-only
  subject?: string,                   // required for create
  blockedBy?: number[],               // initial dependency ids

  // create + update
  description?: string,               // long-form detail
  activeForm?: string,                // present-continuous label shown while in_progress
  owner?: string,                     // agent/owner assigned to this task
  metadata?: Record<string, unknown>, // on update, a null value deletes that key
  decision?: string,                  // a question only the user can answer; "" removes it (update)
  decisionOptions?: string[],         // suggested answers, shown as choices by /todos triage

  // update-only
  answer?: string,                    // record the user's answer to the open decision
  addBlockedBy?: number[],            // additive merge into blockedBy
  removeBlockedBy?: number[],         // additive removal from blockedBy

  // update / get / delete
  id?: number,

  // update (sets this task's status) or list (filters by status)
  status?: "pending" | "in_progress" | "completed" | "deleted",

  // list-only
  includeDeleted?: boolean,           // default false — hides tombstones
})
```

`update` merges `metadata` key by key into the existing record; passing `null`
for a key removes it, and emptying the record drops the field entirely.
`addBlockedBy` and `removeBlockedBy` are additive — do not resend the whole
array.

## Decisions

A task can carry a **decision**: a question only the user can answer. The task
stores it as `decision: { question, options?, answer? }` and *waits for the
user* while `answer` is absent. Such a task:

- shows `!` in the overlay, in `/todos` and in the tool result, and the overlay
  heading counts it (`! 2 to decide · /todos triage`);
- cannot move to `completed` until an answer is recorded (an answer and the
  status change can come in one `update`);
- is listed first in `/todos` and is never dropped by overlay overflow.

The question is trimmed. On `update`, a different question replaces the old one
and drops its answer and options; the same question again changes nothing; `""`
removes the decision. `decisionOptions` are trimmed and de-duplicated and replace
the current choices; they need a decision on the task. `answer` needs a decision
and is non-empty. A completed task cannot take an open decision.

The user answers with `/todos triage` (see [overlay.md](./overlay.md#todos-triage)),
which records each answer through the same reducer and hands the answers to the
agent. When the user answers in chat, the agent records it with `update` `answer`.
The model is told never to answer a decision itself; the reducer cannot tell who
wrote an answer, so that rule lives in the prompt guidance.

## Status transitions

| From | Allowed targets |
| --- | --- |
| `pending` | `in_progress`, `completed`, `deleted` |
| `in_progress` | `pending`, `completed`, `deleted` |
| `completed` | `deleted` |
| `deleted` | _(terminal)_ |

A transition to the current status is always accepted and reported as a no-op.
`delete` keeps the task as a tombstone so historic `blockedBy` references still
resolve; a tombstone cannot be updated. Tombstones are hidden from `list` unless you
pass `includeDeleted: true` or `status: "deleted"`.

A field that does not apply to the action is refused, not dropped: `id`, a status
other than `pending`, or `addBlockedBy`/`removeBlockedBy` on `create`, and
`blockedBy` on `update`.

## Dependencies

`blockedBy` holds the ids this task waits on. Validation runs before the state
is mutated, so a rejected call leaves the list untouched:

- a dependency id that does not exist is rejected;
- a dependency that is already tombstoned is rejected;
- blocking a task on itself is rejected;
- an `addBlockedBy` that would close a cycle in the graph is rejected.

`get` also reports the reverse edges as a `blocks:` line, derived from the other
tasks' `blockedBy` arrays.

## Return envelope

```ts
{
  content: [{ type: "text", text: string }], // human-readable summary of the op
  details: {                                 // full snapshot — replay reads this back
    action: TaskAction,
    params: Record<string, unknown>,
    tasks: Array<{
      id: number,
      subject: string,
      description?: string,
      activeForm?: string,
      status: "pending" | "in_progress" | "completed" | "deleted",
      blockedBy?: number[],
      owner?: string,
      metadata?: Record<string, unknown>,
    }>,
    nextId: number,
    error?: string,                          // present only on a rejected call
  },
  structuredContent: object,                 // JSON copy of details matching outputSchema; on errors too
  isError?: true,                            // present only on a rejected call
}
```

The tool declares an `outputSchema` mirroring the JSON shape of `details` (absent optional keys
omitted) and returns `structuredContent` on both success and rejected calls.

## Persistence

`details` is the persistence format. Every successful call embeds the complete
post-mutation snapshot. Every call that changes the list (`create`, `delete`,
`clear`, or an `update` that changed something) also saves the same `details`
object as a `rpiv-todo-state` custom entry on the session branch. Custom entries
are never sent to the model.

The custom entry matters when `todo` is called from another tool, such as a Pi
codemode script: Pi records that call only as a short summary on the outer
tool's result, so its own `details` never reach the branch.

The session-lifecycle handlers rebuild state by walking the branch and taking
the last `rpiv-todo-state` snapshot. Sessions saved before these entries existed
fall back to the last `todo` tool result's `details`. Either way, tasks survive
`/reload`, `/resume`, `/tree` and compaction without any disk writes.

## Content strings

| Situation | `content[0].text` |
| --- | --- |
| Created | `Created #3: Write the parser (pending)` |
| Created with a decision | `Created #3: Pick the DB (pending, needs user decision)` |
| Updated, decision still open | `Updated #3 — waits for the user's decision` |
| Updated with a status change | `Updated #3 (pending → in_progress)` |
| Updated without a status change | `Updated #3` |
| Update that changed nothing | `No change: #3 already matches the requested values (status: in_progress)` |
| Deleted | `Deleted #3: Write the parser` |
| Cleared | `Cleared 7 tasks` |
| `list` row | `[in_progress] #3 Write the parser (writing the parser) ⛓ #1,#2` |
| `list` row, open decision | `[pending] #3 Pick the DB ! needs user decision: Postgres or SQLite?` |
| `list` row, answered | `[pending] #3 Pick the DB (decided: Postgres)` |
| `list` with nothing to show | `No tasks` |
| Any rejection | `Error: <message>` |

The `No change` reply exists so a model that re-issues an identical update sees
that it was a no-op instead of a fresh `Updated #N`.

## Error messages

| Message | Cause |
| --- | --- |
| `subject required for create` | `create` without a non-blank `subject`. |
| `blockedBy: #N not found` | `create` naming an unknown dependency. |
| `blockedBy: #N is deleted` | `create` naming a tombstoned dependency. |
| `id required for update` / `get` / `delete` | `id` omitted. |
| `#N not found` | No task with that id. |
| `update requires at least one mutable field: subject, description, activeForm, status, owner, metadata, decision, decisionOptions, answer, addBlockedBy, or removeBlockedBy` | `update` with only an `id`. |
| `decisionOptions needs a decision` | Options on a task with no question. |
| `decisionOptions: an option is empty` | A blank option. |
| `answer is for update only` | `answer` on `create`. |
| `answer needs a decision on the task` / `answer is empty` | Nothing to answer, or a blank answer. |
| `#N waits for the user's decision ("…"); record their answer before completing it` | `completed` while the decision is open. |
| `#N is completed; a completed task cannot wait for a decision` | A new open decision on a completed task. |
| `illegal transition completed → in_progress` | Target status not reachable from the current one. |
| `cannot block #N on itself` | `addBlockedBy` includes the task's own id. |
| `addBlockedBy: #N not found` / `is deleted` | Unknown or tombstoned dependency. |
| `addBlockedBy would create a cycle in the blockedBy graph` | The edge would close a cycle. |
| `#N is already deleted` | `delete` on a tombstone. |

Errors are returned in-band with `isError: true`: `content` carries `Error: …` and
`details.error` carries the bare message. Task state is unchanged.

## Prompt guidance

The tool ships a `promptSnippet` and ten `promptGuidelines` bullets telling the
model to treat the list as the session's plan of record (create tasks before
starting, update every touched task before the final reply), when to open a
decision instead of guessing and never to answer one itself, to keep exactly one
task `in_progress`, to mark work completed immediately rather than in batches,
never to complete a task with failing tests, and the literal `update {id, status}`
call shape for changing a task's status.

## Session reminder

At the start of each run, while any task is `pending` or `in_progress`, the
extension adds a hidden custom message (`rpiv-todo-reminder`, `display: false`)
with the open list (at most 20 rows, the rest counted) and a note on `!` tasks.
It is a persisted message, not a system-prompt edit, so the cached prompt prefix
does not change. It is skipped when the text equals the last reminder of the
session, which is still in context; compaction and a tree jump reset that, so the
next run gets a fresh one. Turn it off with `sessionReminder: false`
([configuration.md](./configuration.md#sessionreminder)). Both are overridable — see
[configuration.md](./configuration.md#guidance).
