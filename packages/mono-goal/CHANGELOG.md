# Changelog

All notable changes to `@hs1n/mono-goal` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **A failed save no longer makes a goal active in memory only.** One activation serves the revive, `/goal resume` and Continue: it saves first, then changes memory, then closes the decision. On a failed save the goal stays `blocked`, in memory and in the store, with a notice. Continue gives that notice once and tries again at the next poll.
- **A goal keeps its judge model and its regression rule.** `judgeModel` and `stopOnRegression` are stored with the goal at `/goal`; a config change during a goal has no effect on it, and a resume keeps them. A goal with no judge model (none was set, or a stored goal from before) takes it from the config when it is loaded or resumed.
- **The blocked text names the workstream** in `/goal resume <workstream>`. While a desk decision waits, it says to answer that decision with `/desk`.
- **Ending a blocked goal sets its workstream `done`**: the `Stop the goal` answer and `/goal off`.

- **Only the user's answer acts on a goal's decision.** An answer that an agent recorded, or a decision that changed after mono-goal opened it, is not acted on: the goal stays blocked and a fresh decision waits for the user.
- **`/goal resume` withdraws the goal's decision**, so an old answer never applies to a later stop. It stops the decision poll during the acceptance dialog and reads the goal again after it, so a check that ended meanwhile does not roll the counters back.
- **A regression is found across an `unknown`**: a fail after a pass is a regression also with `unknown` verdicts between them, and after a reload.
- **A goal stopped by the attempts or continuation limit revives** from the failed criteria of the latest check, also one where the judge was skipped. A revive withdraws the stop's decision; a goal whose decision the user already answered is not revived, and the answer acts.
- **The decision context names every open criterion**, also at a stop where the judge failed or was skipped.
- **The blocked notice names the decision**: `Waiting on desk decision #<id>; answer it with /desk.`
- **A failed send of the Continue continuation** gives a notice to run `/goal resume`.
- **An invalid `maxCostUsd` in the config** gives a warning at `/goal` that names the value.

### Added

- **`--no-stop-on-regression`** turns off the regression stop for one goal.
- **A judge eval set.** `npm run eval:goal-judge` runs the judge on 20 labelled cases (10 known-good, 10 known-bad) in `eval/cases/`. It prints the false pass rate, the false fail rate and the `unknown` rate, and a table for each case. It writes the model id, the prompt hash and each verdict to `.artifacts/mono-goal-eval/`. It exits non-zero on any false pass. `--dry-run` prints the judge inputs and calls no model. It is not in `npm test` or in a hook, because it calls a paid model.
- **A limit stop opens a desk decision.** The goal and its workstream become `blocked`, and one desk decision asks the user: `Continue with a new budget`, `Change the criteria` or `Stop the goal`. Its context names the limit, the cost and each open criterion with its reason, exit code and output end. The owner session polls the decision every 3 s and acts after the undo window. Continue resets the counters and the cost, sets the goal `active` and sends one continuation. Stop clears the goal. Change, or a typed answer, keeps it blocked and tells the agent without a turn. A withdrawn or missing decision keeps it blocked with a notice. A second stop opens no second decision. `/goal` shows `waiting on desk decision #<id>`. `/goal off`, a goal that replaces it and an achieved goal withdraw the decision.
- **Autonomy limits.** Five limits stop the loop: a regression (`stopOnRegression`, default on), the cost (`maxCostUsd`, `--max-cost <usd>`, no default), the attempts per criterion (`maxAttemptsPerCriterion`, `--max-attempts N`, default 2), no progress (`maxStaleRuns`, `--max-stale N`, default 2 checks) and the total continuations (`maxTurns`, `--max N`, default 3). A stop blocks the goal. The notice names the first limit in that order and lists the others. The limits and their counters are saved with the goal. `/goal` says `no cost limit set` when no cost limit applies, and `/goal` alone shows the continuations, the cost and the attempts of each failing criterion.
- **The goal's cost.** Each check adds the cost of the session entries since the last check: assistant and tool result messages, `usage` entries, and compaction and branch summary entries. `details.usage` and `details.cost` are not added. The cost survives a reload.

- **Command criteria run.** After each settled run, `mono-goal` runs each command in the project directory. Exit code 0 is a pass; any other code is a fail. No model is used. A timeout is a fail. The limit is `commandTimeoutSec`, default 120 s. The commands run before the judge, also when the judge is skipped.
- **The user accepts each command.** `/goal` and `/goal resume` list the commands and ask once. The accepted text is saved with the goal, for the project folder (its real path). A command that is not accepted, or whose text changed, does not run. It is `unknown`, and the goal blocks. Without an interactive UI nothing is asked. A goal resumed in another folder asks again. An acceptance saved in the old flat shape counts as not accepted. The dialog shows bidi marks, zero-width marks and unusual spaces as escapes, so the text shown is the text that runs. The accepted commands are in `desk.db`: a process that can write that file can change them.
- **Commands use Pi's shell settings.** The runner uses `shellPath` from Pi's settings and runs `shellCommandPrefix` on the line before each command, as Pi's bash tool does. The guard and the dialog see the command without the prefix.
- **A status line while commands run.** In the interactive UI it shows `goal: <id> <command> — Esc cancels`. It is cleared when the commands end.
- **`/goal resume` sets a blocked goal active.** The next check blocks it again when the cause remains.
- **The bash guard rules apply to each command.** They apply also when `mono-bash-guard` is off. A blocked command is `unknown` and blocks the goal.
- **Escape stops the command check.** No verdict is saved and no continuation is sent. The notice is `Goal check cancelled`.
- **The continuation shows the output of a failed command.** Each verdict keeps its exit code and the last 4 000 characters of output. One continuation shows at most 8 000 characters of output.
- **Command verdicts are saved.** A command that passed and now fails is a regression, also after a reload. A guard block is not saved, so a pass, a block and then a fail is a regression. When the judge call fails, the notice still names each command regression.
- **The goal survives `/reload` and a resumed session.** It is saved in the desk file (`@hs1n/mono-desk-store`) under a desk workstream, with its verdicts, continuations, status and owner session. The session that owns it loads it at `session_start`. `/goal resume <workstream>` moves it to the current session; the old one stops at its next check. `--workstream <name>` names the workstream. The default is `<project>/<feature>/NN` for a `.scratch` ticket, else `<project>/<slug of the title>`; `<project>` is the folder name of the project. A store that does not open is a notice: the goal then works in this session only.
- **A goal of another session is safe.** `/goal` on a workstream whose open goal another session owns is refused with a notice; it names `/goal resume` and `--workstream`. A refused `/goal` keeps the current goal. The parser uses the store's limits (`--max` up to 1000, at most 100 criteria of 4000 characters), and a config `maxTurns` above 1000 is capped.
- **The check saves in one step and fails closed.** The verdicts and the goal state of a check are saved in one transaction, only while this session owns the goal; when it does not, no continuation is sent. When the store cannot be read, the check is skipped with a notice and sends nothing. A failed write of `achieved` or `cleared` says that the stored goal is still open.
- **Open goals are found again.** `/goal off` with no goal in memory clears the open goals this session owns, an exhausted one too. With several open goals, `session_start` loads the newest and names the others. `/goal resume` checks that the stored criteria are readable before it takes the goal, and its notice names the goal it cleared.

### Fixed

- **A judge timeout says so.** The 60 s limit reported `judge call aborted`, the same as a cancel; it now reports `judge call timed out after 60s`.
- **Only the user's own input defuses a queued continuation.** A user message sent by another extension (`sendUserMessage`) no longer marks the goal continuation as stale.
- **A late continuation no longer revives a finished goal.** Pi defers a continuation sent from `agent_settled` until input the user gave during the check has run; it could then arrive after the goal was achieved, cleared or replaced and tell the agent to keep going. Such a continuation is now replaced by a note not to act on it.
- **A hung judge call cannot stall the session.** It is aborted after 60 s; until then Pi deferred every prompt and command, `/goal off` included.
- **The judged output is data.** It is sent inside `<assistant_output>` tags and the judge prompt says to ignore instructions in it; the judge's reason is cut to one line of at most 200 characters before it reaches the agent.

### Changed

- **Breaking: the loop stops earlier, and never as exhausted.** With the default limits, a criterion that keeps failing stops the loop at the third check, on attempts, before 3 continuations. A regression stops the loop; set `stopOnRegression: false` for the old behaviour. The continuation limit now blocks the goal instead of marking it exhausted, so `/reload` loads it and `/goal resume` takes it. A defused continuation gives back its attempts too. It makes a goal active again only when the attempts or the continuation limit alone stopped it.
- **Breaking: the judge needs its own model and judges each criterion.** Set `judgeModel` (`provider/id`, not the session model) in `~/.config/mono-goal/config.json`. Without it, judgment criteria are `unknown` and the goal becomes `blocked`: no continuation is sent and no turn is used. The judge reads the run's tool calls and results. It gives each criterion `pass`, `fail` or `unknown`, or `keep` to reuse the last verdict when the run has no new evidence. A pass that turns into a fail is reported as a regression. The continuation names only the criteria the agent can fix.
- **Side-call plumbing now comes from `@hs1n/mono-sidecall`.** The runtime facade lookup, best-effort usage recording and judge prompt loader are shared with `rpiv-advisor` and `mono-subagent`; the local `sidecall.ts` is gone. Behaviour is unchanged, including the provider/model fallback chain and error messages.

### Added

- **A goal is a title plus criteria.** `/goal <title> | <criterion> | …` gives the criteria inline; a literal `|` goes inside backticks. `/goal --ticket <path>` reads the `- [ ]` lines of a ticket. A criterion that ends in ``check: `<cmd>` `` is a command criterion.
- **Each judge call's usage is recorded in the parent session.** `judgeGoal` returns the response's `provider`, `model` and `usage` (also on aborted, error, empty and unreadable replies), and the extension calls `pi.appendUsage({ kind: "goal", ...report, note: "goal check: <goal>" })`, so the footer cost, session totals and the `/session` per-model breakdown count it. Best effort: a missing or throwing `appendUsage` never fails the check.
- **First release.** The `/goal` command sets a goal for the session; after each settled agent
  run a side model call checks the final assistant output against the goal. When the goal is not
  achieved yet, the extension sends a follow-up that continues the agent, up to 3 continuations
  by default (`maxTurns` in `~/.config/mono-goal/config.json`, or `/goal --max N`).
