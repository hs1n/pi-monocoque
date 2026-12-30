# @hs1n/mono-desk

The `desk` tool for [Pi Agent](https://github.com/badlogic/pi-mono). An agent raises a decision
that only you can make, keeps working, and picks the work back up when you answer. You answer
with `/desk` from any Pi session. Workstreams (owner, status, next step, what they are blocked on) sit
on the same desk, so one place shows what needs you and where things stand.

## Install

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or `/reload` in a running session.

## Quick start

Ask the agent for work that needs your choice ("pick a database for the API and start on it").
It raises a decision, and the footer of every Pi session shows `! 1 to decide (api)`: `api` is
the asking session's role: `PI_DESK_ROLE`, else its session or folder name, until you set one
with `/desk role api`. Two sessions in one folder become `api` and `api-2`, and the second is
told so once, so you can name it.

Type `/desk` (or press `alt+k`) and press `1`–`9` to answer. The asking session gets your answer
10 seconds later and carries on.

| Key | Does |
| --- | --- |
| `1`–`9`, `enter` | Answer with a choice (the cursor starts on the agent's `★ recommended` one) |
| `t` | Type an answer |
| `e` | Show the full context, when it is long |
| `c` | Ask the agent a question back; it revises the decision, and the header says what changed |
| `s` / `S` | Snooze for an hour / until 09:00 tomorrow |
| `u` | Take an answer back, within 10 seconds |
| `w` | Withdraw the decision |
| `Tab` | What you decided today, the workstreams and the live sessions |

On the Workstreams tab, `n`, `b` and `d` set a workstream's next step, what it is blocked on, or done;
`c` asks the session that tracks it how it is going. That session is told of your edits, and
its answer shows on the row for a day.

Before you stop for the day, `/desk wrap` asks every session to record where its work stands.

Two forms are for you only: they start no turn and add nothing to the agent's context.
`/desk doctor` shows the desk file's path and size, its schema version against the one the code
expects, the backups, the open counts and the sessions (stale: no report for 30 s). It reads the
file only. `/desk export [<workstream>]` writes one workstream, or all open ones, with its change
log and its decisions to `desk-export-<name>-<date>.md` in `.artifacts/` when that folder exists,
else in the project folder. It never replaces a file: a second export gets `-2`.

The mouse works too, in Pi's fullscreen mode: click a tab, a row or a choice. `/desk help` lists
the commands and keys.

## What you get

- **Decisions that wait for you, not block the agent**: the agent raises a question with options, context and the option it would pick, and keeps working on what does not depend on it.
- **Answer question dialogs from anywhere**: a question an agent asks with `ask_user_question` also shows up on the desk, and answering it there closes that dialog in its own session.
- **The asking session resumes on your answer**: it gets the answer as a message and starts a turn, or gets it when you resume it if it was not running.
- **Told, not just shown**: every footer counts what waits and names, by role (`/desk role api`), the sessions stopped on you, and flags a workstream that replied to your question until you open `/desk` there; a new decision rings the terminal bell once across all sessions (`/desk bell off` quiets it).
- **Where each workstream stands**: what it waits on, which session works on it, and what moved since you wrapped up and who moved it; you can ask that session from the board (or the dialogs of an RPC host) and read its reply there.
- **Answers keep their author**: an answer you give with `/desk` is yours, an agent can record one only from what you said in its own session, and other sessions' text is shown as data, never followed.
- **Local only**: the desk is one SQLite file in `~/.local/share/mono-desk/`, readable only by you.

## Reference

- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-desk/docs/architecture.md) —
  the tool's actions, `/desk` and its RPC dialogs, the answer watcher, question dialogs, the
  footer, notices and bell, and the limits.

## Requirements

- Pi Agent `>=1.8.0` (Node 22.19 or newer), which includes the built-in `node:sqlite`.

## Related

- [`mono-desk-store`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-desk-store) — the desk itself: the SQLite store.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
