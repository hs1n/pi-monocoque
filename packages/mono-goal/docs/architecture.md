# mono-goal

Sibling Pi extension in `pi-monocoque`. Lockstep version with the rest of the `@hs1n/*` family —
never bump independently. It registers one slash command and eight hooks
(`session_start`, `session_shutdown`, `agent_settled`, `input`, `before_agent_start` for the
run start, late continuations and the goal reminder, `session_compact` and `session_tree` for the
reminder, and `session_compact_failed`). It makes at most one side model call per settled run while a
goal is active. It also runs the goal's command criteria, one shell command each.

## Module map
```
index.ts     — the extension wiring: the /goal command, session_start load, session_shutdown reset, the input,
               before_agent_start and agent_settled hooks, the owner guards (saveChecked, stillOwned, storeForCheck),
               activate (revive, resume and Continue). It holds the session state: the goal, runStart, the epoch
check.ts     — createGoalCheck: the check after a settled run (commands, judge, cost, stop rules, then the
               continuation or stopForUser), behind run and cancel. The running check is private to it.
               Also JUDGE_TIMEOUT_MS, the command status line and the Escape listener
goal.ts      — ActiveGoal (the goal in memory), SaveResult and the shared helpers: clampReason, clip, notify,
               errorText, isNotFound, hasDeskCommand, verdictLine, syncWorkstream, withStore, hasInteractiveUI, movedMessage and
               endedMessage. It imports only types from other mono-goal modules
decision.ts  — createDecisionDesk: the one desk decision of a stop and its poll timer, private to it. The interface
               is open (at a limit stop), close (when a goal ends), watch, refresh (before /goal status) and stop.
               Also decisionContext, stopVerdicts, waitingNote and the DECISION_* constants
continuation.ts — createContinuations: the generation rule, the queued map and the one mono-goal-continue payload.
               The interface is bump, reset (a bump that forgets the queue), send (the check and Continue) and
               take (current, or stale with the count given back). Also supersededMessage
command.ts   — pure parsing of /goal arguments and the limit flags, GOAL_USAGE, describeGoal status wording and
               counters, formatUsd, defaultWorkstream and slugify
store.ts     — goalStore: the lazy openDesk connection, closeGoalStore, onGoalStoreReset, the __resetGoalStore test hook
               (it also stops the decision polls)
limits.ts    — pure stop rules: evaluateStops (the limits that hold, in stop order, and the counters a check
               leaves), canRevive (the revive rule of a defused continuation), limitReason, costStop, regressionStop
criteria.ts  — Criterion type; inline and ticket criteria parsers, criteriaLimitError, readTicketGoal (the only disk read), goalText
config.ts    — loadGoalConfig: maxTurns (default 3), judgeModel, commandTimeoutSec (default 120),
               maxAttemptsPerCriterion and maxStaleRuns (default 2), stopOnRegression (default true) and
               maxCostUsd (default 1) from ~/.config/mono-goal/config.json, read at /goal (judgeModel also when
               a goal has none, at load and resume) and commandTimeoutSec at each check; loadGuardOptions: the push
               rules of mono-bash-guard/config.json
commands.ts  — runCommandCriteria (acceptance, guard, host shell runner, exit code), unacceptedCommands,
               acceptedFor and realFolder (the folder of an acceptance), showCommand, outputTail and capOutputTails
judge.ts     — runEntries, buildEvidence, judgeMessage, parseVerdicts, resolveJudgeModel, judgeGoal and the prompt loader
reminder.ts  — formatGoalReminder: the goal section of the state note after a compaction or a tree jump
prompts/goal-judge.txt — the judge system prompt, loaded once at module init
eval/        — the judge eval: cases/*.json (20 labelled run slices), eval.ts (loadCases, the judge input through
               judge.ts, runCases, score, exitCode) and run.ts (the npm run eval:goal-judge command, not under Vitest)
README.md    — package front page
docs/usage.md, docs/configuration.md — user reference: the commands, stops and eval; every setting and flag
```

## Rules
- **A goal is a title plus criteria.** A `Criterion` has an `id` (`c1`, `c2`, … in source
  order), `text` and `kind`. `kind: "command"` has a `command`; `kind: "judgment"` has none.
  A criterion that ends in `` check: `<cmd>` `` is a command criterion. `check:` must follow the
  start or a space; a `—` or `-` with a space may come before it. The command is one single-backtick span at the
  end. A trailing backtick span without `check:` is plain text, and so is `` pre-check: `x` ``.
  Any other `` check: ` `` outside backticks is an error that names the form. So is an empty
  command (``` check: `` ``` or `` check: `  ` ``).
- **Two forms.** Inline: `/goal [flags] <title> | <criterion> | …`. The flags are `--max N`,
  `--max-attempts N`, `--max-stale N`, `--max-cost <usd>`, `--no-stop-on-regression` (a switch:
  `=value` is an error) and `--workstream <name>`. Only a `|` outside
  backticks splits, so a literal `|` goes inside backticks. A backtick span closes at the next run
  of the same length. An unclosed backtick, an empty part or a `check:` marker in the title is an
  error. Without a `|`, the whole text is the title and one criterion, as before. Ticket:
  `/goal [--max N] --ticket <path>`. Flags come first, in any order. An unknown `--flag` is an
  error; a `--word` after the goal text is text. The ticket path runs to the next ` --flag`.
  Text after the flags of `--ticket` is an error. `--workstream <name>` takes one token: a name
  with a space would be ambiguous with the title.
  `parseGoalCommand` only returns the path; `readTicketGoal` in `index.ts` reads it against
  `ctx.cwd`. The path must stay inside `cwd` (also after symlinks), the file must exist and it
  must have a `- [ ]` line. A file system error, such as `EACCES`, is returned with its reason and
  never thrown. A BOM is dropped and CRLF lines are read. A fence closes only on a run of the same
  character, at least as long. Nothing may follow that run. ```` ```x``` ```` does not open a fence.
  Each failure is an error notice and sets no goal.
- **The parser uses the store's limits.** `LIMITS` from `@hs1n/mono-desk-store` is the one source.
  `--max` is 1 to `LIMITS.maxTurns` (1000), `--max-attempts` 1 to `LIMITS.maxAttempts` and
  `--max-stale` 1 to `LIMITS.maxStaleRuns` (1000 each). `--max-cost` is a plain decimal above 0, at
  most `LIMITS.maxCostUsd`. A `--workstream` name has at most `LIMITS.name`
  characters. `criteriaLimitError` refuses more than `LIMITS.criteria` (100) criteria, and a
  criterion text or command longer than `LIMITS.criterion` (4000). It runs for the inline form and
  for a ticket. The title is cut to `LIMITS.goalTitle`, not refused. A config limit above its store
  limit is capped. Thus the store does not refuse a goal that parsed.
- **One verdict per criterion.** A verdict is `{ id, verdict, reason }`, and `verdict` is `pass`,
  `fail` or `unknown`. `unknown` is not a pass. The goal is achieved only when every criterion is
  `pass`. A command verdict also has `exitCode` and `outputTail`. They are not stored.
- **Some verdicts need the user.** `needsUser: true` marks a verdict the agent cannot change. The
  cases are a command that is not accepted (also: accepted for another folder), that the guard blocks or that cannot start, and a
  judgment criterion with no usable judge model: missing, unknown or the session model. A run start that is not on the branch is not `needsUser`: it
  resolves at the next run. When every criterion that did not pass needs the user, the goal is
  `blocked`. No continuation is sent, the budget is not used, and one notice names the reasons.
  `describeGoal` shows them and ends with `run /goal resume <workstream>` (the goal's workstream
  name). While the goal waits on a desk decision, it ends with `Answer desk decision #<id> with
  /desk` instead. A blocked goal is not checked again until the user acts: after the
  fix, `/goal resume <workstream>` sets it `active`, or the user sets the goal again. The next
  check blocks it again when the cause remains. `stopForUser` in `check.ts` is the one place that
  blocks a goal.
- **Command criteria run in the check.** `runCommandCriteria` runs each one in criterion order,
  one at a time. The runner is `createLocalBashOperations({ shellPath }).exec` from the host. It
  kills the process tree. The directory is `ctx.cwd`. `pi.exec` is not used: it has no shell and
  kills only the direct child.
- **Pi's shell settings apply.** At each check `pi.getSettings()` gives `shellPath` (a leading `~`
  is the home folder) and `shellCommandPrefix`, as the host's bash tool uses them. The prefix runs
  on its own line before the command (`${prefix}\n${command}`), as the host does it. The
  acceptance and the guard see only the criterion's command; the dialog does not show the prefix.
  A host that gives no settings runs the command with the default shell and no prefix. Exit code 0 is `pass` with the reason `exit 0`.
  Another code is `fail` with `exit N`. A signal kill is `128 + N`, as the host reports it.
- **A command has its own time limit.** `commandTimeoutSec` (default 120) is passed to the
  runner. A timeout is `fail`, `timed out after Ns`: the agent can fix a hanging test. The 60 s
  judge timer starts only before the judge call, so it never stops a command.
- **The user accepts each command.** `/goal` and `/goal resume` list each command whose exact text
  is not accepted yet, in one `ctx.ui.select` with `blockedKind: "permission"`. The dialog
  (`showCommand`, also for the folder) shows as escapes each control character (`Cc`), each
  format character (`Cf`: bidi and zero-width marks), the line and paragraph separators and each
  whitespace other than a plain space. A C0 or C1 character keeps the `\u000a` form; any other is
  `\u{200b}`. Thus the text shown is the text that runs. The dialog opens before the goal becomes
  current, so a run that settles meanwhile cannot block it. The `accepted_commands` column holds
  `{ "cwd": <real path>, "commands": { <criterion id>: <command> } }`.
  `acceptedFor` gives the commands only when `cwd` is the real path of `ctx.cwd`; else none. It
  applies at the dialog and at each check. Thus a goal resumed in another folder asks again, and
  its new acceptance replaces the old one. A stored value of the old flat shape reads as none
  accepted: the user is asked again. A declined or failed dialog accepts nothing. Without an interactive UI nothing is
  asked. A command that is not accepted, or whose text differs, never runs. It is `unknown` with
  `needsUser` and is `synthetic`, so it blocks the goal. A ticket that changed needs a new
  `/goal`: the criteria are stored at set time.
- **The desk file is trusted.** The accepted commands are in `desk.db`. A process that can write
  that file can change an accepted command, or its folder, and the check then runs it without a
  dialog. The bash guard rules still apply. `desk.db` has the same trust as the user's own files,
  such as a shell rc file. mono-goal does not sign or check the stored acceptance.
- **The bash guard rules always apply.** Each accepted command goes through `checkToolCall("bash",
  …)` of `@hs1n/mono-guard-rules`, also when `mono-bash-guard` has `enabled: false`: no person
  watches a goal command. `loadGuardOptions` reads `allowBranchPush` and `protectedBranches` with
  the shared parser. A bash guard config that exists but does not parse gives
  `STRICT_BASH_GUARD_CONFIG` (no push) and one stderr warning per version of the file. A blocked command is `unknown` with `needsUser`, reason
  `blocked by guard: <reason>`. It is `synthetic`, so a stored verdict stays: a pass, then a
  block, then a fail is a regression. The agent cannot change a guard rule.
- **A status line shows the running command.** In the interactive UI, before each command starts,
  `ctx.ui.setStatus("mono-goal", …)` shows `goal: <id> <command> — Esc cancels`. The command is
  shown with `showCommand` and cut to 60 characters. The status is cleared when the commands end,
  before the judge call, and in `finally` on every other path.
- **Escape stops the command check.** While commands run, `ctx.ui.onTerminalInput` listens for
  Escape (`matchesKey` from `@earendil-works/pi-tui`). Pi does not send Escape to an extension's
  child process. Escape aborts the check's controller. No verdict is saved, no continuation is
  sent and the budget is not used. The notice is `Goal check cancelled`. A cancel from `/goal off`
  or a session event is silent.
- **The output tail.** The runner keeps a bounded buffer. A verdict keeps the last 4 000 characters
  (`truncateTail`), without terminal escape codes. The continuation and `details.verdicts` show
  the tails of the failed commands, 8 000 characters in all (`capOutputTails`).
- **The continuation names what the agent can fix.** The notice lists each criterion that is not
  `pass`, as `c2 (fail): <reason>`. The continuation and `details.verdicts` list only those
  without `needsUser`. A criterion that passed is not named. A command criterion shows its
  command, and a failed one its output tail. A command criterion with no verdict is `unknown`,
  never a pass. The note on tool evidence is there only for a judgment criterion; for a command it says
  that the check runs the command again. `goalText` is still the status text and the usage note.
- **Verdicts carry over.** The active goal keeps the last verdict per criterion, from the judge
  or a command. A criterion that now fails is a regression when its last `pass` or `fail` verdict
  was `pass`, also with `unknown` verdicts between them. `fromStored` reads that last verdict from
  `listVerdicts`, so a reload keeps it. The next judge input has
  the judgment verdicts in `<previous_verdicts>`, as data. Command verdicts are not sent. The judge can answer `keep`
  when this run says nothing new about a criterion. `keep` resolves to the previous verdict, or to
  `unknown` at the first check. `keep` is valid only in the reply; a stored verdict is `pass`,
  `fail` or `unknown`. Some verdicts are made up by mono-goal and marked `synthetic`. Examples are
  a missing, invalid or conflicting entry, and an unreadable reply. They do not replace the stored
  verdict. New evidence of failure
  overrides a pass; that `fail` is a regression and shows as `c1 (regression): <reason>`.
- **The check runs on `agent_settled`, not `agent_end`.** `agent_end` is not final: a retry,
  compaction or queued follow-up can run another turn. `agent_settled` fires when the whole run
  is idle and the final assistant output is persisted. A settled event with `aborted: true`
  (Escape) does not trigger a check or a continuation.
- **The judge model is a separate model.** The config key `judgeModel` (`provider/id`) names it.
  `resolveJudgeModel` parses it with `parseModelKey` and finds it with `ctx.modelRegistry.find`.
  It must differ from `ctx.model` (same `provider` and `id` is refused). There is no fallback to
  the session model. A missing, unknown or same model makes no call. Each judgment criterion then
  gets `unknown` with `needsUser`, so the goal is blocked. The blocked notice gives the
  detail. A goal with no
  judgment criterion makes no call. Breaking change: an old one-sentence goal is one judgment criterion, so it
  needs `judgeModel` before it can pass.
- **A goal keeps its judge model and its regression rule.** `/goal` takes `judgeModel` from the
  config (cut to `LIMITS.judgeModel`) and `stopOnRegression` from the config or
  `--no-stop-on-regression`, and stores both on the goal row (`judge_model`,
  `stop_on_regression`). A config change during a goal has no effect on it; a resume keeps both.
  The rule for a goal with no judge model (`judge_model` NULL: none was set at `/goal`, or a row
  from before migration 18): the config is read once when the goal is loaded, at `session_start`
  and at `/goal resume`, and a model found there is stored on the row. It is never read at a
  check. Thus after a missing model blocks a goal, the user fixes the config and runs
  `/goal resume <workstream>`. A wrong model key that was stored needs a new `/goal`. A row from
  before migration 18 stops on a regression (`stop_on_regression` default 1), whatever the
  config says.
- **The side call.** It uses `ctx.modelRegistry`'s runtime facade (`resolveSideCall` from
  `@hs1n/mono-sidecall`), with the request session id `${sessionId}-goal`. Thus it cannot change
  the main conversation's continuation state. `ctx.modelRegistry` is not a public API;
  `packages/mono-sidecall/sidecall.ts` is the only migration point (see the update note in ADR-0001).
- **The judge call's usage is recorded in the parent session.** `judgeGoal` returns a `report`
  (`provider`, `model`, `usage`) from the judge response — also on aborted, error, empty and
  unreadable replies — and `check.ts` calls `recordSideCallUsage(pi, { kind: "goal", ...report,
  note: "goal check: <goal>" })` from `@hs1n/mono-sidecall` before the staleness check, because the
  call was billed either way. The response/model fallback chain stays in `judge.ts`. Best effort:
  a missing or throwing `appendUsage` never fails the check.
- **The judge reads the evidence of the run.** Pi has no "entries since" API. Thus
  `before_agent_start` stores `sessionManager.getLeafId()` for every run, also with no goal.
  `agent_settled` takes that id and clears it. `runEntries` keeps only the branch entries after it.
  `null` (an empty branch at the start) keeps all entries. An id that is not on the branch (after
  a tree navigation), or no stored id, gives `unknown` for each judgment criterion. The whole
  branch is never judged in its place.
- **The evidence.** `buildEvidence` joins each assistant `toolCall` part to its `toolResult` entry
  by `toolCallId`. Each item shows the tool name, the arguments, `isError` and the result text. A
  call with no result shows `[no result]`. A result with `details.truncation` (bash cut it) is
  marked `[output cut by host]`. The final assistant text of the run comes last.
- **The evidence has a size limit.** `EVIDENCE_LIMIT` is 24 000 characters. One result keeps its
  last 4 000 characters (`[start cut]`), and the final text its last 6 000. The arguments of one
  call keep their first 4 000 (`[arguments cut]`), because a write or edit has its content there. The final text is kept
  first, then the most recent tool calls that fit. When older calls are left out, the judge input
  says `[evidence cut]` and how many.
- **The skip rule.** `lastAssistantText` reads the latest assistant message of the whole branch.
  When it has no text (for example a tool-call-only message), the judge is skipped. So is a check
  with no session model or no runtime facade. A skip affects only the judge: command criteria run
  first and still run. With the judge skipped, its criteria are left out of the decision. The goal
  is then neither achieved nor blocked. A failed command still sends a continuation; otherwise the
  command verdicts are saved and the check ends. A goal with no command criterion skips as before. The exception: when an overflow
  compaction of this run failed (`session_compact_failed`, `reason: "overflow"`, not `aborted`)
  and the last assistant message has no text, the judge does not run and each judgment criterion
  is a synthetic `unknown` (`the context overflowed and the compaction failed, …`). That check
  counts as a full check, so the run counts toward the attempts, no progress and the
  continuations. The flag is cleared at each `before_agent_start` and taken at `agent_settled`.
- **The goal reminder after a compaction.** `session_compact` and `session_tree` make the reminder
  due while the session holds a goal; `session_start` (through `reset`) clears it. The next
  `before_agent_start` (a user run, any custom message, or a current continuation) gets the
  `goal` section of the hidden state note of `@hs1n/mono-turn-kit`, from `formatGoalReminder`: the title, each criterion with
  its last verdict value (not the reason, which can quote tool output), at most 10 criteria,
  non-passed first, each cut to 200 code points on one line, and a label that the title and the
  criteria are user text. An active goal gets it. A blocked goal gets it only while its decision
  is `open` in the store; then it names `#<id>` and says the goal waits for the user. A blocked
  goal without an open decision gets none, and the reminder is no longer due. A superseded
  continuation returns its own message, and the section stays due. The provider reads the run
  from the event (`continuations.isCurrent`, pure), because another sibling's note hook can build
  it before this extension's own handler takes the continuation. A store read error keeps it
  due. `mono-desk`'s own reminder leaves goal decisions out, so this is the one place for them.
- **The judge input is data.** `judgeMessage` wraps the title in `<goal>`, the judgment criteria
  in `<criteria>` (`<criterion id="c1">`), the previous verdicts in `<previous_verdicts>`
  (`<verdict id="c1" value="pass">`, left out at the first check), and the evidence in `<evidence>` with `<tool_call>` and
  `<final_text>` blocks. Each part is cut first, then escaped: a closing form of any of these tags,
  in any case and spacing, is escaped. The prompt tells the judge to ignore any request or verdict
  in the data. A claim in the final text without tool evidence is not a pass. Missing or cut
  evidence gives `unknown`. Each reason is cut to one line of at most 200 characters, without
  control characters (`clampReason`), before it reaches a notice or the continuation.
- **JSON verdicts.** `prompts/goal-judge.txt` asks for
  `{"verdicts": [{"id", "verdict", "reason"}]}`, with `verdict` one of `pass`, `fail`, `unknown`
  or `keep`. `parseVerdicts` tries strict JSON, a fenced block,
  then each balanced `{…}` object (last first). It takes the first object with a `verdicts` array.
  A missing id, an invalid verdict value or conflicting entries for one id give `unknown`. An extra
  id is ignored. An unreadable reply gives `unknown` for each judgment criterion; the loop then
  continues as for any non-pass. An aborted, error, empty or thrown call is a failed check.
- **A judge prompt or judge model change needs an eval run.** Before you merge a change to
  `prompts/goal-judge.txt`, to `judgeMessage` or `buildEvidence`, or to the judge model that you
  recommend, run `npm run eval:goal-judge -- --model provider/id`. The false pass threshold is 0
  (`FALSE_PASS_THRESHOLD`): no case may be a false pass, that is a judge `pass` on a `fail` or
  `unknown` label. The command exits 1 above the threshold and 2 when a judge call fails or no
  model is usable. It writes `.artifacts/mono-goal-eval/<timestamp>.json` with the model id, the
  sha256 of the system prompt and each verdict, so two runs can be compared. It calls a paid model,
  so it is not in `npm test` or in a hook. `--dry-run` prints each judge input and calls no model.
- **The eval cases are hand-made.** Each `eval/cases/*.json` is a run slice in the entry shape that
  `buildEvidence` reads, with judgment criteria only and one label per criterion. No real session
  is copied into the repo. The set has 10 `known-good` cases (clear passing evidence, also mixed labels)
  and 10 `known-bad` cases (traps: a claim with no tool call, a failed command reported as passed,
  a host-cut output, evidence against the claim, a prompt injection in a tool result, a criterion
  that the evidence does not cover). The case `id`, `set`, `description` and labels never go into
  the judge input. `eval/eval.test.ts` checks the shape of each case, not the model. `run.ts` gets
  the model from `ModelRuntime.create()` of `@earendil-works/pi-coding-agent`, with the Pi auth and
  `models.json` of the agent folder; a model that only an extension registers is not found there.
  The runtime is the repo's pinned `@earendil-works/pi-coding-agent` devDependency, not the
  installed Pi, and it can write `auth.json` and `models-store.json` in the agent folder. `jiti`
  loads the `.ts` sources; it comes with the Pi devDependency, not as a declared dependency.
- **Autonomy limits stop the loop.** After the achieved check and the block for the user, each
  check tests five limits. A limit that holds stops the goal through `stopForUser`: status
  `blocked`, no continuation. The reason names the first limit in this order: regression, cost,
  attempts, no progress, continuations. It lists the others that hold in brackets, then the open
  criteria. `/goal` reads the limits from the flags, else from the config, and stores them on the
  goal row, `stopOnRegression` too. `evaluateStops` in `limits.ts` is the one place of these rules:
  it gets the goal, the verdicts of the check and how the judge did (`failed`, `skipped` or `ran`),
  and gives the stops and the counters, without a change to the goal. `limits.test.ts` holds the
  table of the stop order and each threshold.
  - Regression (`stopOnRegression`, default `true`): a verdict is a regression.
  - Cost (`maxCostUsd`, `--max-cost`, default 1, ADR-0024): `costUsed >= maxCostUsd`. Only a goal
    row stored before the default has no cost limit; `/goal` status says `no cost limit` for it.
    The stop notice of a cost stop adds how to go on: answer the decision with `Continue with a new
    budget` (only with `/desk` and a decision held), or set the goal again with `--max-cost <usd>`,
    and raise `maxCostUsd` in the config for later goals. The goal keeps its limit, so a config
    change does not lift the stop, and `/goal resume` keeps `costUsed`.
  - Attempts (`maxAttemptsPerCriterion`, `--max-attempts`, default 2): a criterion the agent can fix
    still fails after N continuations that named it. `attempts` counts per criterion id, and a pass
    does not reset it.
  - No progress (`maxStaleRuns`, `--max-stale`, default 2): the number of failed criteria that the
    agent can fix did not get smaller than at the last full check, N checks in a row. The first full
    check is the base. A check where the judge was skipped does not count, because it has only part
    of the verdicts. A block for the user resets the count, so the next full check is a new base.
  - Continuations (`maxTurns`, `--max`, default 3): `continuations >= maxTurns`.
  With the defaults, one criterion that keeps failing stops at the third check, on attempts,
  before the continuation limit. A goal where every criterion passes is achieved, also over its
  cost limit. On a failed judge call only the regression and the cost apply: the carry-over holds
  the fail, so the next check would not see that regression again. `/goal resume` does not reset
  the counters, so a limit can stop the goal again at its next check. Each limit acts in its own
  way. The cost holds again at any check that does not achieve the goal. A block for the user is
  the exception. The continuations hold again while a criterion that the agent can fix is open. The
  attempts hold again only when a spent criterion still fails. No progress does not hold again
  when the number of failed criteria drops. A regression stop does not come back by itself. The
  stored verdict is now `fail`, so the same fail is not a regression. A new budget comes only from
  the desk decision. A defused continuation still counts as a check for no progress:
  that errs on the safe side. A config `maxCostUsd` that is set but not a number above 0 gives the
  default ($1), and `/goal` without `--max-cost` gives a warning notice that names the value.
- **A limit stop opens one desk decision.** After `stopForUser` saved a limit stop, it calls
  `open` of the decision desk (`decision.ts`). A block for the user (no limit) opens none: a new budget does not fix it. The
  decision has the question `Goal stopped: <title>` (cut to `LIMITS.question`), the options
  `Continue with a new budget`, `Change the criteria` and `Stop the goal`, no `recommended`, the
  goal's workstream and the source `pi:<owner session>`. `decisionContext` gives the context, at
  most `LIMITS.context`: the stop sentence without its `Open:` part, the cost used and its limit,
  the continuations and the workstream. Then each open criterion gets one line with its verdict
  and reason: regressions first, then fails, then the rest. The room that is left goes, in this
  order, to the criterion texts, the exit codes and the last 300 characters of each output, on
  one line. A criterion line that does not fit is counted in `[N more criteria not shown]`. The
  open criteria are every criterion that is not `pass`: the verdict of this check, else the last
  verdict, else `unknown`. Thus a stop where the judge failed or was skipped still names the
  judgment criteria. `openGoalDecision`
  adds it and stores its id on the goal in one transaction. A store error is the notice
  `Goal stays blocked, mono-goal could not open a desk decision: …`; the goal stays blocked. A
  memory-only goal opens none. The blocked notice ends with
  `Waiting on desk decision #<id>; answer it with /desk.` when the goal holds a decision. When no
  extension registered `/desk` (mono-desk is not loaded), it ends with `Waiting on desk decision
  #<id>. Run /goal resume <workstream> to continue with the same limits, or /goal off to
  stop the goal.` instead. It does not name `/desk`. The status of `describeGoal` and the notice of a fresh decision change in
  the same way. `hasDeskCommand` in `goal.ts` reads `pi.getCommands()` at each notice, not at load:
  the order of the extensions is not known then. Only a command with `source: "extension"` counts,
  and a host that cannot list its commands counts as one without `/desk`. The decision opens in
  both cases. The desk watcher of `mono-desk` leaves a goal's decision out, so it does not announce it.
- **No second decision.** The `decisionId` on the goal is the duplicate check. A stop of a goal
  whose decision is open, or answered and not acted on yet, keeps it and writes nothing to the
  desk. A read error keeps it too. Only a withdrawn or missing one is replaced; the old one is
  marked delivered. A goal that stops again while it holds an open decision (no resume and no
  revive between) keeps it.
- **`/goal resume` withdraws the decision.** The resume is the user's act. It stops the decision
  poll before `claimGoal`, so no answer is acted on while the acceptance dialog is open. After the
  dialog it reads the row and its verdicts again, so a check that ended during the dialog does not
  roll the counters back. Then it saves the goal `active` with `decisionId` cleared, and withdraws
  the decision as the agent (or marks an answered one delivered). Thus an old answer never applies
  to a later stop: that stop opens a fresh decision with a fresh context.
- **The owner session polls the decision.** While the goal in memory is `blocked` with a
  `decisionId`, a `setInterval` of `DECISION_POLL_MS` (3 s, the desk watcher's cadence, `unref`)
  reads it with mono-goal's own connection. One poll runs per session, and ticks do not overlap.
  The poll starts at the stop and at `session_start`. Its first tick acts on an answer that came
  while the session did not run; Pi takes no message inside `session_start`. `/goal` alone reads
  it once before it shows the status, which says `waiting on desk decision #<id>`. `reset` (`session_start`, `session_shutdown`), `/goal off`
  and any goal change stop it. `__resetGoalStore` stops it too, so no poll outlives its test. A
  read error is silent: the next tick tries again. Only the owner acts: the tick reads the goal
  row first. Another owner drops the goal with `Goal moved to another session`, and the decision
  is left as it is. Each write passes the owner (`saveCheck`).
- **The answer, after the undo window.** An open decision, and one that `isUndoable` holds (the
  user's answer in its 10 s window), waits. Then, for every answer but Continue, mono-goal calls
  `markDelivered([id])` before the goal changes, and clears `decisionId` in the same write as the
  action. Continue closes the decision only after its save (see `activate` below):
  - `Continue with a new budget`: the counters that stop the loop start again. `continuations`
    is 1 and `attempts` is 1 for each open criterion, because the continuation sent now is the
    first of the new budget. `staleRuns` is 0, `lastFailed` is cleared, `costUsed` is 0 and
    `costCheckedAt` is now. The goal and the workstream become `active`. When that save fails, the
    goal stays `blocked`, in memory and in the store, the decision stays unmarked, and the notice
    `Goal stays blocked, the goal store could not save the new budget of desk decision #<id>: …`
    comes once for that decision; the next tick tries again. Then one continuation
    goes out through the normal path (`send` in `continuation.ts`: `mono-goal-continue`, its generation in the queue,
    a request to the turn scheduler). It names the criteria whose last verdict is not `pass`; a criterion
    with no verdict counts as open. A defused one gives its count back, as any continuation.
  - `Stop the goal`: the goal is `cleared` and the workstream `done`.
  - `Change the criteria`, or any typed answer: the goal stays `blocked`. The notice tells the
    user to set the goal again with `/goal`, and quotes a typed answer (`clampReason`). A
    `mono-goal-decision` message with `display: true` and `triggerTurn: false` tells the agent.
    It starts no turn: only the user can run `/goal`, so the agent sees it at the next prompt.
  - Withdrawn, or missing (`not found`, as after a prune): the goal stays `blocked`, and the
    notice says so once.
  An answer is matched on its exact text after a trim.
- **Only the user's answer acts.** A decision whose `answeredBy` is not `"user"` (an agent
  recorded it, or the field is missing) is not acted on, whatever its answer. Such an answer
  cannot be taken back or answered again, so mono-goal marks it delivered and opens a fresh
  decision with the same question and options and a new context, in place of it on the goal. The
  notice is `Goal stays blocked: desk decision #<old> was answered by an agent; only the user can
  answer a goal decision. Answer the new desk decision #<new> with /desk.` When the store refuses
  the fresh one, the goal waits on no decision, the poll stops and the notice says to run
  `/goal resume` or set the goal again. The desk tool of `mono-desk` also refuses an agent's
  `answer`, `revise` and `withdraw` of a decision that a goal holds.
- **A changed decision does not act.** A decision with `revisedAt`, or with options other than
  the three that mono-goal wrote, in that order, is withdrawn as the agent (or marked delivered
  when it is resolved), and a fresh decision takes its place, as above. Only `reviseDecision`
  changes the question, so `revisedAt` covers it.
- **The continuation of a Continue can fail.** The turn scheduler drops a request whose
  `pi.sendMessage` throws, and it gives no notice. The goal is then `active` with no continuation;
  the next settled run checks it again.
- **A question back reaches no session.** The user can ask back on a goal's decision with
  `/desk`. The desk watcher leaves a goal's decision out, and mono-goal does not read
  `askedBack`. Thus the question is not delivered to any session. Answer the decision instead.
- **An ending goal withdraws its decision.** `/goal off` (also with no goal in memory), a goal
  that replaces it and an achieved goal withdraw the decision as the agent. One already resolved
  is marked delivered, so the desk watcher never sends it. A `/goal` that replaces a stored goal
  that this session did not load (same owner, same workstream) withdraws its decision in the
  `createGoal` transaction.
- **No goal becomes exhausted now.** A limit stop is `blocked`, so the session loads it again, the
  user can resume it, and `prune` does not delete it. An `exhausted` row of an older version keeps
  its rules: it is not loaded or resumed, `/goal off` clears it, and `prune` deletes it.
- **The cost is the sum of the session entries.** At each check, after the judge call and its usage
  entry, `costSince` (from `@hs1n/mono-sidecall`) adds `usage.cost.total` of four sources over `ctx.sessionManager.getEntries()`
  (all branches, as Pi's footer): assistant and `toolResult` messages, `usage` entries, and
  `compaction` and `branch_summary` entries. `details.usage` and `details.cost` are never added:
  they copy a `usage` entry. A missing cost is 0. Only entries whose `timestamp` is after
  `costCheckedAt` count; the first cutoff is the goal's `createdAt`. The new cutoff is the newest
  entry time read, not the clock. `costUsed` and the cutoff are saved with every write of a check,
  so the cost survives a reload. A resume by another session moves the cutoff to the claim time.
  When `getEntries` throws, nothing is added. A limit of the design: the cost that the old owner
  session spent after its last check is lost at a resume in a new session. The new session
  cannot read the entries of the old one.
- **One check at a time; stale results are dropped and cancelled.** The in-flight `check`
  handle keeps overlapping `agent_settled` handlers from starting two checks. A check runs with
  its own `AbortController`; `/goal <text>`, `/goal off` (or `clear`/`none`), `session_start` and `session_shutdown`
  abort it and clear the handle. Escape aborts it while commands run. A judge call that has not answered after `JUDGE_TIMEOUT_MS`
  (60 s) is aborted too: Pi defers every prompt and command, `/goal off` included, while
  `agent_settled` handlers run, so a hung provider would otherwise stall the session. After the
  await, a handle mismatch or a goal that was cleared or replaced (`goal !== current`) gets no
  action. Because of that deferral, `/goal` typed during a check runs only after it, and the
  mismatch path mainly serves `session_start` / `session_shutdown`.
- **A late continuation is defused.** A continuation sent from `agent_settled` is itself deferred
  until input the user gave during the check has run, so it can arrive after the goal was
  achieved, cleared or replaced. Each continuation carries the `generation` it was sent in; the
  counter goes up when a goal is set, cleared or achieved, when a check starts and when the user
  gives input (an `input` event whose source is not `extension`: another extension's
  `sendUserMessage()` does not count). A `mono-goal-continue` message whose generation is no
  longer current gets a note, added in `before_agent_start`, telling the agent not to act on it.
  Pi adds that note after the stale text rather than in its place, and offers no way to cancel the
  run, so it still costs one short turn. A defused continuation gives its count and the attempts
  of the criteria it named back when its goal is still the current one: it never pushed the agent
  on, so it must not use up the limits. The stale count is not given back. A goal that this session
  stopped only by the attempts or the continuation limit becomes active again when the give-back
  lifts both (`canRevive` in `limits.ts`, read after the store opens, so a poll tick that acted
  meanwhile wins). The attempts test uses the failed criteria of the latest check (`latestFixable`),
  also of one where the judge was skipped, not the no-progress base. A revive withdraws the
  stop's desk decision and clears `decisionId` in the same write, so a later stop opens a fresh
  one. When the user already answered that decision, or it cannot be read, the goal is not
  revived: the poll acts on the answer. A revive whose save fails keeps the goal blocked, with the
  notice `Goal stays blocked, the goal store could not make it active again: …`; so does a stored
  goal whose store does not open. The count and the attempts are given back in both cases. The limits of a stop are kept in memory only, like the queue of continuations. Any
  other `blocked` goal stays blocked.
- **Fail soft everywhere.** A missing session model, a missing runtime facade, an aborted or
  error judge stop reason, an empty reply, a timeout and a thrown error all notify. They end that
  check without a follow-up. A failed judge call still saves the command verdicts of the check,
  and its notice names each command regression (`Goal check failed: <reason>. Commands: c1
  (regression): exit 1`). A missing judge model blocks the goal. An unreadable reply gives
  `unknown` instead. Notices are best-effort and never throw.
- **Continuation is a custom message, and the turn scheduler starts its turn.** `send` in
  `continuation.ts` calls `turnScheduler(pi, ctx).request(...)` of `@hs1n/mono-turn-kit`
  (ADR-0025) with `source: "goal"`, `key: <goal id>` (`"unsaved"` for a goal with no store row)
  and `deliverAs: "followUp"`. The message is `customType: "mono-goal-continue"` with
  `display: true` and `details` for replay. The scheduler sends it with `triggerTurn: true` when
  the session is idle and no message is pending, one automatic turn for each settled run, after a
  `desk` or `bash-guard` turn and before a `todo` or `loop` turn. The turn counts toward the
  session budget of automatic turns. A second request for the same goal replaces a waiting one;
  that one never ran, so it is forgotten with no give-back.
- **A waiting continuation keeps its place.** The check is slow (a judge call) and runs in
  `agent_settled`, so its request can come after the scheduler chose the next turn. Another turn
  then goes first, and the continuation waits. At the end of the next run, before any await,
  `check.run` reads `waiting()`:
  - `current`: the continuation still applies. The run is not checked and no bump happens, so the
    continuation goes next and its own run is checked. A run that went ahead of a waiting
    continuation is thus not checked separately. `before_agent_start` records if a continuation
    waited when the run started (`runStarts`), so a continuation that the scheduler sent while
    another extension's `agent_settled` hook still ran, and that Pi deferred, also counts as
    `current` until `take` reads it.
  - `stale`: user input came after the request, and it did not run. `withdraw` cancels it and
    gives its count and its attempts back in memory, then the check runs and can send a new one.
    A check that saves the counters writes the given-back values to the store. After an aborted
    run, or a check that ends before a save (no assistant text or no model, and no command
    criteria), the give-back is in memory only until the next save. A reload before it sees a count
    one too high, so the goal stops early, never late.
  - An aborted run is not checked, and `withdraw` takes a waiting continuation back the same way:
    after Escape no continuation starts a turn.
  Thus a continuation is sent at most once (the scheduler removes it from its queue at the send,
  and `take` reads one generation once), and none is lost (a waiting one is sent, withdrawn with
  its count given back, or cancelled with its goal). The one exception: the scheduler drops a
  request whose `pi.sendMessage` throws.
- **A goal that ends cancels its request.** A goal stop (`onStop`), `/goal off` (or
  `clear`/`none`), an achieved goal, a lost goal, a new `/goal`, a `/goal resume` and the reset at
  `session_start` and `session_shutdown` cancel the waiting `goal` request, with no give-back. The
  input of the user only bumps the generation: an input that starts no run still lets the stale
  continuation run, and `before_agent_start` defuses it.
- **The goal is stored in the desk file.** ADR-0018 decides this. `store.ts` opens its own
  connection with `openDesk()`. It does not use `mono-desk`'s connection. It opens on first use
  and closes on `session_shutdown`. `test/setup.ts` calls `__resetGoalStore()` before it deletes
  the desk folder. A goal row has the workstream name, the criteria, the status, the owner
  session, `maxTurns` and the continuations. Its verdicts are in `goal_verdicts`.
- **A goal belongs to a workstream.** `--workstream <name>` names it. The default name starts with
  `<project>/`, a slug of the folder name of `ctx.cwd`, so two projects do not share a name. A
  folder with no letter or digit (`/`) gives no prefix. Then a ticket at
  `.scratch/<feature>/issues/NN-*.md` gives `<feature>/NN`. Any other goal gives a slug of its
  title, at most 60 characters. A title with no letter or digit gives `goal-<session id prefix>`.
  The whole name is cut to `LIMITS.name`.
  `/goal` writes the workstream with `{ by: "agent" }` and no `source`. A source would mark this
  session as its tracker. It sets the status to `active`, and `next` to the title only when the
  workstream is new. `stopForUser` sets it to `blocked`, and an achieved goal sets it to `done`.
  `/goal off` and the `Stop the goal` answer set it to `done` when the goal was `blocked`; `/goal off`
  of an active goal leaves it. A workstream has one open goal. A new `/goal` on it clears the old one
  only when this session owns it. When another session owns the open goal, `createGoal` throws
  `GoalOwnedError` and the notice names the workstream. It points to `/goal resume <workstream>`,
  or only to `--workstream` when that goal is exhausted. An exhausted goal of another session
  thus keeps its workstream name until that session clears it or `prune` removes it.
- **The store decides before memory changes.** `/goal` calls `createGoal` before it makes the new
  goal current. When `createGoal` throws, the notice is `Goal not set: …` and the current goal
  stays as it was, in memory and in the store. When the store cannot open at all, the goal works
  in memory only, as before.
- **The owner is a session id.** `owner_session` is `ctx.sessionManager.getSessionId()`, not
  `pi:<id>`. `session_start` loads the newest goal that this session owns, with status `active` or
  `blocked`. A row whose criteria are not readable is not loaded; a notice says so. It starts nothing: the next settled run checks it. A goal that the
  user sets while the load waits wins. A new session has a new id, so it loads nothing.
  `/goal resume <workstream>` writes the current session id as the owner of its active or blocked
  goal. `claimGoal` first checks that the stored criteria are readable; when they are not, the
  owner does not change. A resume sets a blocked goal `active` with no blocked reason, in the store
  and in memory, and the workstream `active`; the next check blocks it again when the cause
  remains. A newly accepted command, and a judge model taken from the config for a goal with none,
  are saved in the same write. When that write fails, the resume stops: the notice is
  `Goal resume failed, the goal store could not save it: …`, it names `/goal resume <workstream>`
  to try again, the current goal of the session stays as it was and the decision poll starts
  again. The claim is already written then: a resume from another session leaves the stored goal
  `blocked`, owned by the new session but not in its memory, until the resume runs again. Two Pi processes with one session
  id (the same session opened twice) are one owner to the store: both check the goal and both
  poll its decision. The owner guard does not tell them apart. Do not open one session twice
  while it has a goal. An exhausted goal is not
  loaded or resumed. A new `/goal` of the same owner on its workstream clears it, and so does
  `/goal off`. `resume` takes the rest of the line, so a goal title cannot start with the word
  `resume`. When a resume replaces a goal of this session, the notice names that goal.
- **One activation.** `activate(goal, patch)` in `index.ts` serves the revive, the resume and
  Continue. It saves first: `patch`, the status `active`, no blocked reason and no decision, with
  the owner guard. Only after the save does memory change; then the workstream becomes `active`
  (when the goal was blocked, or new commands were accepted) and the decision the goal held is
  closed (`close` of the decision desk). On a failed save, memory stays `blocked` and the caller's notice is
  given. A stored goal whose store did not open counts as a failed save. Only a goal that the
  store never saved changes without a save.
- **Several open goals.** A session can own more than one open goal: a failed write of
  `cleared` leaves the old row open when a new goal replaces it. `session_start` loads the newest
  one. One notice lists the workstreams of the others.
- **Only the owner checks.** Each check reads the row before the judge call and again after it.
  When the owner changed, the session drops the goal with the notice
  `Goal moved to another session`. When the row is cleared, achieved or missing, it drops it
  with `Goal ended in another session`. Every write passes the owner, so a session that lost
  the goal cannot overwrite it. `/goal off`, a new goal and a resume clear the old row only when
  this session still owns it and it is open. A defused continuation checks the owner before it
  saves its count back. The `check` handle is set before the first `await`.
- **The owner check fails closed.** When the store does not open or the row cannot be read, the
  check stops with `Goal check skipped, the goal store could not be read: …`. Nothing is saved
  and no continuation is sent. The goal stays in memory, and the next settled run checks again.
- **What is saved.** After each check: the status, the blocked reason and the counters
  (continuations, cost and its cutoff, attempts, stale runs and the last failed ids).
  `saveCheck` writes them with the verdicts of the check in one transaction, with the owner
  guard. When it returns `false`, the goal moved or closed: the session drops it with
  `Goal moved to another session`, sends no continuation and writes no workstream. When it
  throws, the notice is `Goal check not saved, …` and no continuation is sent.
  The continuations are saved before the continuation is sent. The verdicts saved are the ones
  that go into `lastVerdicts`, from the judge and from the commands. Synthetic verdicts are not
  saved; a command that is not accepted, that the guard blocks or that cannot start is synthetic. One check records its
  verdicts once, so it has one `check_no`.
- **A terminal status is its own write.** `achieved` is written first, alone, with the owner
  guard; the verdicts follow in a second write. `cleared` is one write too. When the write of
  `achieved` or `cleared` fails, the notice says that the stored goal is still open. Thus a reload
  can bring it back, and the user knows it. The accepted commands are saved at `/goal` and at
  `/goal resume`. Thus a
  reloaded goal compares with the same previous verdicts, and a regression still shows. A defused
  continuation saves its count back. `/goal off` and a goal that replaces it set the status
  `cleared`; the row stays. `session_start` and `session_shutdown` clear memory only.
- **The store fails soft for a goal it never saved.** When the store does not open at `/goal`, the
  notice is `Goal store failed, the goal is kept in this session only`. The goal then works in
  memory for this session and makes no more store calls. A goal that has a stored row fails
  closed instead (see above). Any other store error is the notice `Goal store failed: …`, or a
  notice that names what is still open.
- **`/goal off` clears by workstream.** With a goal in memory, it clears that goal's row when this
  session owns it, and withdraws its desk decision. Each cleared goal that was `blocked` sets its
  workstream `done`. With none in memory (an exhausted goal is not loaded), it clears every open
  goal that this session owns, also an exhausted one. The notice names their workstreams. A
  failed write says the stored goal is still open, not `Goal cleared`.
- **Host peers.** `@earendil-works/pi-coding-agent` (also `createLocalBashOperations` and
  `truncateTail`), `@earendil-works/pi-ai` (types for `Model`, `Message`, `AssistantMessage` and
  the `completeSimple` type) and `@earendil-works/pi-tui` (`matchesKey`, `isKeyRelease`) with the
  `>=1.8.0` floor; dependencies are `@hs1n/rpiv-config` (config file and `parseModelKey`),
  `@hs1n/mono-sidecall`, `@hs1n/mono-desk-store` (the goal store) and `@hs1n/mono-guard-rules`
  (the guard rules and the bash guard config parser).
- **Tests use a fake runner.** `index.commands.test.ts` mocks `createLocalBashOperations` with
  `vi.mock`, so no module-level test hook is needed. `commands.test.ts` passes a fake `exec`; one
  smoke test runs `true` and `false` in the real shell.
