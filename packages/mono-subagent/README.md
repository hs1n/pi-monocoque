# @hs1n/mono-subagent

A lightweight `Agent` tool for Pi with exactly four roles, one per step of a
Plan-Do-Check-Act loop. It replaces the `@tintinweb/pi-subagents` dependency of
`@hs1n/rpiv-pi`.

```
Agent({ subagent_type: "plan", description: "locate config loaders", prompt: "..." })
```

| Role | Does | Tools |
|---|---|---|
| `plan` | investigate and decide: locate, analyse, trace precedent, research the web | read, grep, find, ls, bash, web_search, web_fetch* |
| `do` | carry out a planned change | read, grep, find, ls, bash, edit, write |
| `check` | verify: review, audit, test claims against code | read, grep, find, ls, bash |
| `act` | fix what check found, lock in what worked | read, grep, find, ls, bash, edit, write |

\* `web_search` / `web_fetch` only when `@hs1n/rpiv-web-tools` is installed.

`plan` and `check` are read-only. They have no `edit` or `write` tool, and a guard
(`bash-guard.ts`) blocks each `bash` command that is not on a read-only allowlist.
The allowlist has `git log`, `git show`, `git diff` and other read-only git
subcommands, plus `ls`, `cat`, `grep`, `rg`, `find`, `head`, `tail`, `wc` and a
few more. The guard also blocks redirection to a file, command substitution, a
variable assignment before a command, and the options that write or run a
program (for example `find -delete`, `sort -o`, `git diff --output`). Test
runners, linters and build tools are blocked, because they run project code,
which can write files. Use `do` or `act` to run tests.

## Behaviour

- Each call runs in a fresh, in-memory child session. The child sees only
  `prompt`, plus the project's context files (`AGENTS.md`). It loads no skills,
  and no extension except the ones its role names, so it cannot dispatch
  another subagent.
- Several `Agent` calls in one assistant message run in parallel, at most
  `maxConcurrency` at a time (default 6).
- The tool returns the child's final message. An aborted or failed child
  returns an error result.
- There are no named agents. A specialised task is a role plus a prompt; to
  reuse a long instruction set, keep it in a file and tell the child to read it
  first (rpiv-pi's skills do this with `skills/_shared/briefs/*.md`).

## Models

The child's model comes from the family's `models.json`
(`~/.config/mono-pi/models.json`, edited with `/mono-models`):

```json
{
  "defaults": "anthropic/claude-sonnet-5-5",
  "agents": {
    "plan": { "model": "anthropic/claude-haiku-5-5", "thinking": "low" },
    "check": { "thinking": "high" }
  },
  "maxConcurrency": 4
}
```

`agents.<role>` wins over `defaults` field by field. With neither, the child uses
the parent session's current model and thinking level. A model key that the
host does not know is an error, never a silent fallback.
