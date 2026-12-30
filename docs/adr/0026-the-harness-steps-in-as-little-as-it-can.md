# The harness steps in as little as it can, and the desk is a control panel

**Status: accepted (2026-12-30).** The user asked to weigh each proposal against this rule and to
do only the ones it supports.

## The context

This repo is a harness around one agent. Its siblings start turns (ADR-0025), set limits
(ADR-0024), guard tools (ADR-0023) and put state back after a compaction. Each of these was
right on its own. Together they began to crowd the agent. After one compaction, up to four
siblings each sent their own hidden message. Two proposals for the desk would have added more.
One was a tool that the agent calls to say that it read an answer. The other was a way for outside
programs to push events into a session.

## The decision

**Five rules decide if the harness steps in, and how.**

1. **Change the sender, not the agent.** The agent does not need to know the harness. Some changes
   make the agent learn something: a new tool to call, or a new rule in its prompt. Such a change
   needs a reason that a change at the sender cannot meet.
2. **Enforce at the boundary, not in the prompt.** A check on a tool call or on a send is a gate.
   A line in the prompt is a request, and it costs context on each turn.
3. **Put text into the context only when state would be lost.** Send it once, keep it short, and
   send one message, not one for each sibling.
4. **A command for the user costs the agent nothing.** `/desk` and its subcommands do not enter
   the context. Prefer them for reports and exports.
5. **When something goes wrong, tell the user. Do not decide for the user.** A default stops and
   notifies. It does not pick an option for the user.

**The desk is a control panel for the local sessions.** It shows what each session waits for,
and it carries the answers back. It is not a tracker of work: the record of the work stays in
GitHub, the ticket, or `.scratch/`. A decision can link to them.

## What was done under these rules

- **One state note after a compaction** (rule 3). The goal, loop, desk and web texts go out as
  one hidden message through `mono-turn-kit`, with a length limit.
- **`/desk doctor`** (rule 4). A read-only report: the desk file, the schema version, the
  backups and the stale sessions.
- **`/desk export`** (rule 4). A workstream and its decisions as a Markdown file.
- **The overdue path** (rules 3 and 5). A test proves that each UI session warns for an
  overdue decision of any session. A headless `ask` result says that no user watches it.

## What was not done, and why

- **An "answer read" mark that the agent sets.** It breaks rule 1. The harness already knows
  when an answer reaches the context. The scheduler cancels its key at `message_end`. After a
  compaction, the state note lists the open decisions again.
- **A way for outside programs to push events into a session.** It breaks rule 3, and it adds a
  writer of untrusted text. A `/loop` that checks the outside state pulls it instead.
- **A default action when a decision is overdue.** It breaks rule 5: the harness would pick an
  option for the user. The first proposal was "notify or escalate, and fail in headless mode".
  Two parts of it stay, in a smaller form. A third part is dropped.
  - **Notify and escalate: already there, now proved.** Each session with a UI warns once for
    each open decision that turns overdue, the decisions of other sessions too. Thus a decision
    that a headless session raised reaches the user. A test now covers this.
  - **Headless: tell the agent, do not fail.** In a session with no UI, the `ask` result has one
    more sentence: no user watches this session, and the answer comes back only while it runs or
    after it resumes. A failure would break a real use: a `pi -p` job that leaves a decision for
    later.
  - **No wait to end.** `ask` does not make the agent wait. It is for "a decision only the user
    can make, when you can keep working without the answer".
- **A choice of when each answer is sent.** The scheduler already holds a send while the user
  types, orders the sources and never sends an answer twice. A setting would solve a problem
  that no one has seen.
- **Spend for each workstream.** Rule-neutral, but no one needs it yet. `costSince` stays for each
  session.

## Consequences

- A new proposal that adds a tool, a prompt rule or a hidden message must say which rule allows
  it.
- The web line in the state note is a request (rule 2). If it shows no effect, it goes, and
  `docs/security.md` keeps the gap.
- Each new reminder joins the one state note. A sibling does not send its own.
