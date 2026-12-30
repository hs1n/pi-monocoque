# Usage

This file is the user reference of `mono-goal`: the commands, the criteria, the stops and the
judge eval. The settings are in [configuration.md](./configuration.md).

## Commands

| Command | What it does |
| --- | --- |
| `/goal <title> [\| <criterion>]...` | Sets a goal with inline criteria. Without a `\|`, the title is the one criterion. |
| `/goal --ticket <path>` | Sets a goal from a ticket file inside the project. |
| `/goal` | Shows the status of the goal: the counters, the cost and the open criteria. |
| `/goal resume <workstream>` | Takes the open goal of a workstream into this session, or makes a blocked goal active. |
| `/goal off` | Clears the goal. `clear` and `none` do the same. |

The limit flags come before the goal text. They are in
[configuration.md](./configuration.md#flags-for-one-goal). A goal title cannot start with the word
`resume`.

## Criteria

Put each criterion after a `|`. The first part is the title. For example:

```text
/goal ship X | tests pass check: `npm test` | the README names it
```

- A criterion that ends in `` check: `<cmd>` `` is a command criterion. `mono-goal` runs the
  command after each settled run. Exit code 0 is a pass. No model is used.
- The judge decides each other criterion.
- A `|` inside backticks does not split. Put a literal `|` inside backticks.
- Each criterion gets an id in source order: `c1`, `c2` and so on.

`/goal --ticket <path>` reads a ticket file one time, at `/goal`. Each `- [ ]` line is a
criterion, and the `# NN: title` heading is the title. `- [x]` lines are skipped.

The criteria are a snapshot. `mono-goal` saves them with the goal when you set it. It does not
read the ticket again, also not at a reload or a resume. Thus an edit of the ticket has no effect
until you set the goal again with `/goal`.

## Each check

When the agent's run settles, `mono-goal` checks every criterion again, also the ones that passed.

- The command criteria run first, in the project folder.
- Then a separate judge model reads the tool calls and results of the run, then the final text.
  A claim without tool evidence does not pass. Missing or cut evidence gives `unknown`.
- Each criterion gets `pass`, `fail` or `unknown`. `unknown` is not a pass.
- When a run shows nothing new about a criterion, its last verdict stays.
- A criterion that passed before and now fails is a regression: `c1 (regression): …`.

When every criterion passes, the notice is `Goal achieved: …`. Otherwise the notice is
`Goal not met (1/3): c1 (fail): …`, and a follow-up sends the agent back to work. The follow-up
names each open criterion that the agent can fix, with its reason. A failed command adds the end
of its output.

An aborted, failed or timed-out judge call shows a notice and stops that check. It sends no
follow-up. The judge call has a time limit of 60 s.

## Command criteria and your consent

`/goal` lists every command and asks you one time. The accepted text is saved with the goal, for
the project folder. A command that you did not accept, or whose text changed, does not run.

- A goal resumed in another folder asks again.
- Without an interactive UI nothing is asked, and such a command does not run.
- Each command runs with your Pi `shellPath` and `shellCommandPrefix`, and with a time limit.
- The bash guard rules always apply, also when `mono-bash-guard` is off.
- A status line shows the running command. Escape stops the check. Then no verdict is saved.

The accepted commands are in the desk file. A program that can write the desk file can change
what runs. The bash guard rules still apply to it.

## Blocked goals

Sometimes only you can fix what is open. Examples are no judge model, a command that you did not
accept, and a command that the guard blocks. Then the goal is `blocked`. No follow-up is sent and
no budget is used. `/goal` shows the reasons.

A block for you opens no desk decision: a new budget does not fix it. After the fix, run
`/goal resume <workstream>`, or set the goal again. The next check blocks the goal again if the
cause is still there.

## A limit stop and its desk decision

A limit stops the loop and blocks the goal. The limits are in
[configuration.md](./configuration.md#the-limits). A limit stop opens one desk decision with three
choices:

| Choice | What happens |
| --- | --- |
| `Continue with a new budget` | The counters and the cost start again. The goal is `active`, and one follow-up goes to the agent. |
| `Change the criteria` | The goal stays `blocked`. The agent is told, with no new turn. Set the goal again with `/goal`. |
| `Stop the goal` | The goal is cleared, and its workstream is `done`. |

- Answer it with `/desk`. The session that owns the goal acts after the 10 s undo window.
- `/desk` comes from `mono-desk`. When `mono-desk` is not loaded, the stop notice does not name
  `/desk`. It tells you to run `/goal resume <workstream>` to continue with the same limits, or
  `/goal off` to stop the goal. A new budget is not available then.
- A typed answer counts as `Change the criteria`.
- Only your own answer acts. The desk tool refuses an agent's answer. An answer that an agent
  recorded does not act: a fresh decision then waits for you.
- `/goal` shows `waiting on desk decision #<id>`.
- `/goal off` and `/goal resume` withdraw the decision. A later stop opens a new one.
- A question back on the decision with `/desk` reaches no session. Answer the decision instead.

## Resume after a stop

`/goal resume <workstream>` makes a stopped goal `active` again. It does not reset the counters,
so the next check can stop the goal again:

- The cost limit holds again at the next check, unless the goal is achieved or blocked for you.
- The continuation limit holds again while a criterion that the agent can fix is open.
- The attempt limit holds again only when a criterion that used its attempts still fails.
- The no-progress limit does not hold again when the number of failed criteria gets smaller.
- A regression stop does not come back by itself. The saved verdict is now `fail`, so the same
  fail is not a new regression.

A new budget comes only from `Continue with a new budget` on the desk decision.

## Sessions and workstreams

The goal is saved in the desk file of
[`mono-desk-store`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-desk-store), under
a desk workstream.

- `/reload` and a resumed session load the goal again.
- A new session does not take the goal by itself. Run `/goal resume <workstream>` there. The old
  session then stops its checks.
- A session loads only its newest open goal. A notice names the workstreams of the others.
- `--workstream <name>` names the workstream. The default name starts with the project folder
  name. A ticket under `.scratch/<feature>/issues/NN-*.md` gives `<project>/<feature>/NN`. An
  inline goal gives `<project>/<slug of its title>`.
- When another session owns the open goal of a workstream, `/goal` on it is refused. Resume it,
  or name another workstream.
- The desk workstream shows `active` while the goal runs and `blocked` at a stop. It shows `done`
  when the goal is achieved, or when you end a blocked goal.

## Cost and usage

Each judge call records what it spent with `pi.appendUsage` (`kind: "goal"`). Thus the footer
cost, the session totals and `/session` count it.

## The judge eval

Before you choose a new `judgeModel`, run the judge eval from a checkout of this repo:

```sh
npm run eval:goal-judge -- --model provider/id
```

- It calls the model on 20 labelled cases, 10 good and 10 bad.
- It prints the false pass rate, the false fail rate and the `unknown` rate.
- It fails on any false pass: the threshold is 0.
- Without `--model`, it uses the `judgeModel` of your config.
- `--dry-run` prints each judge input and calls no model.
- It writes the result to `.artifacts/mono-goal-eval/`.

The eval calls a paid model, so it is not part of `npm test`.
