# @hs1n/mono-subagent

A lightweight `Agent` tool for Pi with exactly two profiles: `scout` finds facts
and checks claims, and `worker` makes changes. It replaces the
`@tintinweb/pi-subagents` dependency of `@hs1n/rpiv-pi`.

```
Agent({ subagent_type: "scout", description: "locate config loaders", prompt: "..." })
```

| Profile | Does | Tools |
|---|---|---|
| `scout` | investigate, locate, analyse, research the web; review and verify claims with evidence | read, grep, find, ls, bash, web_search, web_fetch* |
| `worker` | carry out a planned change, or fix the findings of a review; run tests | read, grep, find, ls, bash, edit, write |

\* `web_search` / `web_fetch` only when `@hs1n/rpiv-web-tools` is installed.

`scout` is read-only. It has no `edit` or `write` tool, and a guard
(`bash-guard.ts`) blocks each `bash` command that is not on a read-only allowlist.
The allowlist has `git log`, `git show`, `git diff` and other read-only git
subcommands, plus `ls`, `cat`, `grep`, `rg`, `find`, `head`, `tail`, `wc` and a
few more. The guard also blocks redirection to a file, command substitution and
a variable assignment before a command. It blocks the options that write or
run a program, for example `find -delete`, `sort -o` and `git diff --output`. Test
runners, linters and build tools are blocked, because they run project code,
which can write files. A scout cannot run tests. Use `worker` to run tests.

## Behaviour

- Each call runs in a fresh, in-memory child session. The child sees only
  `prompt`, plus the project's context files (`AGENTS.md`). It loads no skills,
  and no extension except the ones its profile names, so it cannot dispatch
  another subagent.
- Several `scout` calls in one assistant message run in parallel, at most
  `maxConcurrency` at a time (default 6).
- `worker` calls run one at a time, in arrival order. Two workers never change
  the working tree at the same time. A worker has its own queue. It does not
  take a scout slot. Scouts can run while a worker runs.
- While a call waits for a slot, the tool sends a progress update with phase
  `queued`. The update gives the number of calls ahead of it, for example
  `scout: waiting for a slot (2 ahead)`. It sends a new update when that number changes. While the child
  runs, each update has phase `running`, the tool call count and the last 5 tool
  names.
- The tool returns the child's final message. An aborted or failed child
  returns an error result. A child that stops at its output token limit returns
  an error result with its partial text.
- There are no named agents. A specialised task is a profile plus a prompt.
  To use a long instruction set again, keep it in a file. Then tell the child
  to read that file first. rpiv-pi's skills do this with
  `skills/_shared/briefs/*.md`.

## Conflict with another `Agent` tool

Pi keeps the first tool that an extension registers under a name. If another
extension, most often `@tintinweb/pi-subagents`, registers `Agent` first, Pi
uses that tool. At session start this package then shows an error with the fix:

```
pi remove npm:@tintinweb/pi-subagents
```

The check sees only the tool that Pi uses. If this package registers `Agent`
first, the other tool is hidden, and no error shows.

## Models

The child's model comes from the family's `models.json`
(`~/.config/mono-pi/models.json`, edited with `/mono-models`):

```json
{
  "defaults": "anthropic/claude-sonnet-5-5",
  "agents": {
    "scout": { "model": "anthropic/claude-haiku-5-5", "thinking": "low" },
    "worker": { "thinking": "high" }
  },
  "maxConcurrency": 4
}
```

`agents.<profile>` wins over `defaults` field by field. With neither, the child
uses the parent session's current model and thinking level. A model key that
the host does not know is an error, never a silent fallback. `maxConcurrency`
applies to scouts only; workers always run one at a time.
