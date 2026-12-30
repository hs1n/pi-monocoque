# Goal verification loop

_Spec for an extension of `mono-goal`. Vocabulary follows `CONTEXT.md`._

**Status:** needs-triage

## Problem Statement

`mono-goal` has a small loop today. It has `/goal <text>` and a judge side call on
`agent_settled`. When the judge says "not achieved", it sends a `mono-goal-continue` follow-up.
A `maxTurns` cap stops it. The loop has four defects:

1. **The goal is one sentence in memory.** It has no acceptance criteria. `/reload`, a new
   session or a resumed session loses it, and the budget goes back to zero.
2. **The verdict is not calibrated.** The judge reads only the last assistant text, that is, the
   agent's own report of its work. The judge is the session model, so the model grades itself.
   No data shows how often the judge is wrong.
3. **The verdict does not find the failed step.** It is one boolean and one reason for the whole
   goal. The continuation cannot point at what to fix, and nothing re-checks the parts that
   passed before.
4. **The autonomy limit is only a turn count.** No cost cap and no "no progress" stop exist. At
   the cap the user gets a notice, which goes away. Nothing waits for the user.

## Decisions made

The user made these decisions on 2026-12-30:

- **Scope:** across sessions. The goal state and its budget survive `/reload`, a resume and a
  new session.
- **Criteria source:** both. Inline criteria in `/goal`, and the `- [ ]` lines of a ticket.
- **Judge model:** a model different from the session model.
- **Stop action:** open a desk decision.
- **State store:** `mono-desk-store`, with the goal attached to a workstream (open question 1,
  decided on 2026-12-30).

## Constraint: this is not a second orchestration layer

ADR-0005 removed a typed workflow runtime (stages, gates, contracts, run journal). Its reason:
the agent orchestrates multi-stage work by hand with the `Agent` tool. This design keeps that
rule:

- `mono-goal` does not plan, split work or dispatch subagents.
- `mono-goal` does three things only: it **judges** each criterion, it **counts** the budget,
  and it **stops** and escalates.
- The agent still decides how to fix a failed criterion.

## Solution

### 1. A goal is a list of criteria with ids

- Inline form: `/goal <title>` followed by criteria, for example
  `/goal "ship X" --criterion "tests pass" --check "npm test"`. The exact syntax is a ticket
  decision.
- Ticket form: `/goal --ticket .scratch/<slug>/issues/NN-<slug>.md`. Each `- [ ]` line becomes a
  criterion. The ticket file stays the source. `mono-goal` does not write to it.
- Each criterion has a stable id (`c1`, `c2`, …) and one of two kinds:
  - **command**: a shell command. Exit code 0 is a pass. No model is used.
  - **judgment**: the LLM judge decides.
- A ticket line can carry a command, for example `` - [ ] tests pass `npm test` ``. The exact
  marker is a ticket decision.

### 2. Calibration has three layers

- **(a) A command decides when a command can decide.** This is the only verdict that needs no
  calibration. Prefer it.
- **(b) The LLM judge reads evidence, not the agent's summary.** The judge gets the tool results
  and command output from the session branch, plus the final assistant text. The verdict for a
  criterion is `pass`, `fail` or `unknown`. `unknown` is not a pass.
- **(c) The judge is measured.** A labelled set of known-good and known-bad cases lives in the
  package. An eval script runs the judge over the set and reports the error rates. The most
  important rate is the **false pass rate**: the judge says `pass` and the label says `fail`. A
  prompt or model change that makes this rate worse must not merge.

The judge model is set in `~/.config/mono-goal/config.json`. When it is not set, or when it is the
same as the session model, every judgment criterion gets `unknown`. `mono-goal` does not fall
back to the session model in silence.

### 3. Find the failed step, fix it, check everything again

- The judge gives one verdict for each criterion, with its id.
- The continuation names only the criteria that failed, with their reasons.
- After each settled run, `mono-goal` checks **all** criteria again, not only the failed ones. A
  fix for `c2` that breaks `c1` shows as a regression.

Verdicts carry over. The judge gets the last verdict of each criterion as data. It can answer
`keep` when a run shows nothing new about a criterion. `keep` gives the last verdict again. New
evidence of failure overrides a pass. That is a regression, and the notice says so.

Some verdicts only the user can change. Examples are a missing judge model and a command that
is not run yet. These verdicts have `needsUser`. The continuation names only the criteria that the
agent can fix. When every open criterion needs the user, no continuation is sent. The budget is
not used, and the goal becomes `blocked`. Section 4 then opens a desk decision.

### 4. Autonomy limits

`mono-goal` stops the loop when one of these occurs:

| Limit | Default | Meaning |
|---|---|---|
| attempts per criterion | 2 | The same criterion failed after 2 continuations that named it. |
| no progress | 2 runs | The set of failed criteria did not get smaller for 2 runs. |
| total continuations | 3 (`maxTurns`, kept) | The count for the whole goal. |
| cost | not set by default | The sum of judge cost and main-run cost for this goal. |
| regression | 1 | A criterion that passed before now fails. |

The defaults are proposals. The user sets the final values in the triage of the tickets.

As built (ticket 07): the defaults above apply, and a missing cost limit means "no cost limit".
The regression limit is the config key `stopOnRegression` (default `true`). No progress counts
checks, not runs: the number of failed criteria that the agent can fix did not get smaller. A check
where the judge was skipped does not count. When several limits hold at one check, the stop names
the first in this order: regression, cost, attempts, no progress, total continuations. The total
continuation limit blocks the goal too; no goal becomes `exhausted` now.

At a stop:

1. The goal status becomes `blocked`. The state stays on disk.
2. `mono-goal` opens a **desk decision**. The decision names the goal, the failed criteria,
   their last reasons and which limit stopped the loop. The decision offers the choices:
   continue with a new budget, change the criteria, or stop the goal.
3. The owner session polls the decision id stored on the goal, with its own store connection.
   After the undo window it marks the decision delivered and acts on the answer. The desk
   watcher leaves this decision out, so the answer comes back once.

### 5. State across sessions

The goal state is: the criteria, the verdict history per criterion, the attempt counts, the
cost used and the status. It must survive `/reload` and a new session.

Proposal: store it in `mono-desk-store`, attached to a desk **workstream**. Reasons:

- `mono-desk-store` is a library (`docs/details.md`), so `mono-goal` can depend on it
  (ADR-0001). `mono-desk` already does.
- A workstream already has an owner, a status (`active`, `waiting`, `blocked`, `done`) and a
  change log. A goal maps to it: the goal is visible on `/desk`, and a stop sets the workstream
  to `blocked`.
- The decision at a stop can name that workstream.

This adds a schema change to `mono-desk-store`. An alternative is a separate store on
`mono-store-kit`. See open question 1.

## Safety of command criteria

A command criterion runs a shell command without a model in the loop. Rules:

- `/goal` shows every command and asks the user to accept them before the first run. A ticket
  file does not give that permission alone.
- Each command has a timeout. A timeout is `fail`, not `pass`.
- The command runs in the project directory, with the same bash guard rules as the agent.
- A changed command (the ticket file changed) needs a new acceptance.

## Out of scope

- Planning, splitting a goal into tasks, or dispatching subagents (ADR-0005).
- Writing to the ticket file, for example ticking `- [ ]` boxes.
- A judge for each subagent run. The judge runs on `agent_settled` of the main session only.

## Host facts

A scout checked these facts in the installed Pi 1.12.0 on 2026-12-30. Hosts older than 1.12.0 in
the `>=1.8.0` peer range were not checked. `H` is `node_modules/@earendil-works` of that install.

### Evidence for the judge

- A tool result is a `type: "message"` entry with `message.role === "toolResult"`. It has
  `toolCallId`, `toolName`, `content`, `isError` and `details` (`H/pi-ai/dist/types.d.ts:453-471`).
- `toolCallId` joins it to the `{type: "toolCall", id, name, arguments}` part of the assistant
  message before it (`types.d.ts:291-304`). The bash command is in `arguments`.
- `rpiv-todo/state/replay.ts:41-64` already reads toolResult entries from `getBranch()`.
- `getBranch()` also returns the entries from before a compaction
  (`H/pi-coding-agent/dist/core/session-manager.js:1114-1124`).
- No API gives "the entries since a point". Store `getLeafId()` at the start of a run, then
  slice the branch after that id. If the id is not on the branch (after tree navigation),
  judge the whole run as `unknown`. Do not use the whole branch.

Limits of the evidence:

- Bash keeps only the **tail** of a long output: 2000 lines or 50 KB
  (`tools/truncate.js:10-11`). The full output goes to a file named in `details.fullOutputPath`.
- `nestedCalls` records calls made inside another tool, but not their results
  (`types.d.ts:434-451`).
- Thus the agent's own tool results are evidence for a judgment criterion, but they are not
  complete. A command criterion does not have this problem: `mono-goal` runs the command itself
  and reads its exit code.

### Cost

- An assistant message has `usage.cost.total` (`types.d.ts:305-338,414`).
- `recordSideCallUsage` writes a `type: "usage"` entry, and that entry is on the branch
  (`session-manager.js:909-923`).
- A full sum adds four sources: assistant `usage`, `usage` entries, `toolResult.usage`, and the
  `usage` of `compaction` and `branch_summary` entries.
- Do **not** add `details.usage` (advisor) or `details.cost` (subagent). They are copies of a
  `usage` entry, so they would count the same cost two times.
- The footer and `/session` add over `getEntries()`, which holds all branches, not over
  `getBranch()` (`core/agent-session.js:3635-3687`).

Decision for the spec: the goal's cost is the sum of the four sources over `getEntries()`. Only
entries with a `timestamp` after the last check of this goal are added. `mono-goal` adds that amount to the
cost used, which is stored in `mono-desk-store`. Thus the cost survives a new session, and a tree
navigation does not remove cost already spent. The number agrees with the footer.

### Which session owns a goal

- A workstream's `owner` is optional free text that the agent writes with `desk track`
  (`mono-desk-store/store.ts:116,410`). It is not a session key.
- A workstream's `source` is `pi:<sessionId>` of the last session that tracked it. Any other
  session overwrites it (`store.ts:1192-1195`).
- A resumed session keeps its id (`session-manager.js:745`). `/new` and a branched session get a
  new id.
- Today `mono-goal` clears the goal on every `session_start` (`mono-goal/index.ts:56,73-78`).

Decision for the spec: the goal record has its own `ownerSession` field. Neither `owner` nor
`source` is used for this.

- At `session_start`, a session loads the goals whose `ownerSession` is its own id. A resumed
  session thus continues its goal with no action.
- A different session (after `/new`, for example) takes a goal only by an explicit command, for
  example `/goal resume <workstream>`. That command writes the new session id to
  `ownerSession`.
- Only the owner session runs checks and continuations. Two sessions never drive one goal.

## Open questions

1. **Eval set size and the merge threshold** for the false pass rate. No number is set.
2. **An ADR.** The new dependency `mono-goal` → `mono-desk-store` and the line drawn against
   ADR-0005 need a decision record.
3. **The schema change in `mono-desk-store`.** A new table for goals, linked to a workstream by
   name, or new columns on the workstream? The ADR ticket decides this.
4. **The cost limit default.** The spec sets no default. Must the user set it for each goal, or
   is a missing value "no cost limit"?

## Ticket outline

The order is the dependency order. Each line becomes one ticket after this spec is accepted.

1. ADR: the goal loop is a verification contract, not an orchestration layer. It also decides
   the schema shape (open question 3).
2. Criteria model and parsers: inline and ticket forms, ids, kinds.
3. Goal store in `mono-desk-store`: criteria, verdict history, attempts, cost used, status,
   `ownerSession`. Load at `session_start`, and `/goal resume <workstream>`.
4. Command criteria: acceptance flow, timeout, guard rules.
5. Per-criterion judge with evidence from the run slice and `unknown`. A separate judge model in
   the config.
6. Eval set and eval script for the judge. Report the false pass rate.
7. Limits: attempts, no progress, regression, cost (summed over `getEntries()`).
8. Stop action: a desk decision, and the answer that comes back to the session.
