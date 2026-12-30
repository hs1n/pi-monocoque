# @hs1n/mono-subagent

A lightweight `Agent` tool for [Pi Agent](https://github.com/badlogic/pi-mono) with exactly three
profiles: `scout` finds facts and checks claims, `reviewer` reviews a diff, plan or claim and
returns findings with severity and evidence, and `worker` makes changes. It replaces
`@tintinweb/pi-subagents` and keeps one level of dispatch: a subagent never starts another.

## Install

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or `/reload` in a running session.

## Quick start

Call the `Agent` tool with a profile, a short label and the complete task:

```js
Agent({ subagent_type: "scout", description: "locate config loaders", prompt: "Find where..." })
Agent({ subagent_type: "reviewer", description: "review parser diff", prompt: "Review the diff..." })
Agent({ subagent_type: "worker", description: "fix loader test", prompt: "Fix the failing..." })
```

`subagent_type` is required. A `scout` or `reviewer` runs read-only; a `worker` edits files. Every
profile starts without a question; set `confirm.<profile>` to `"ask"` to opt in to a confirmation
dialog. All three parameters are required.

## What you get

- **Three profiles, no named agents**: `scout` finds facts and checks claims; `reviewer` reviews a
  diff, plan or claim and returns findings with severity and evidence; `worker` edits files and
  runs commands and tests. A specialised job is a profile plus a prompt.
- **Parallel scouts and reviewers, serial workers**: read-only children share `maxConcurrency`
  (default 6); workers run one at a time, so two workers never change the working tree at once.
- **A read-only bash guard for scout and reviewer**: they keep `bash` for git history, but a
  deny-by-default allowlist blocks every command that can write, and blocks test runners and
  linters.
- **Optional confirmation and a worker guard**: each profile can ask first (`confirm`), and a
  worker runs with an inline deny-list guard that blocks pushes, privilege commands, destructive
  paths and redirects outside the project.
- **Live progress and an overview widget**: each running call shows tool call summaries (never file
  contents), running tokens and cost, and the transcript path, while a TUI widget shows all calls
  in flight with batch totals.
- **The `/subagents` overlay**: in the TUI, `/subagents` lists the dispatches made since the session
  last started in this Pi process (a `/reload` or `/resume` empties it; the child transcripts stay
  on disk) and shows the selected child's live status with the tail of its transcript; up/down
  selects, Esc closes. It is the only entry point to the overlay; the overview widget and `Agent`
  rows are plain text.
- **Child transcripts**: each child writes a normal Pi session file under the agent directory when
  `subagentTranscripts` is on, and old transcripts are pruned at session start.
- **Per-profile models**: `agents.<profile>` → `defaults` → the parent's model and thinking level.
- **Child usage counted in your session**: each dispatch records what it spent with `pi.appendUsage`, so the footer cost, the session totals and `/session` count it.

## Configuration

The config file is the first that exists of `$XDG_CONFIG_HOME/mono-pi/models.json` and
`~/.config/mono-pi/models.json`. This package only reads the file; it never writes it, and you
manage its permissions yourself.

| Key | Effect | Default |
| --- | --- | --- |
| `agents.scout`, `agents.reviewer`, `agents.worker` | Model and/or thinking for that profile (`"provider/model"` or `{ model, thinking }`) | inherit |
| `defaults` | Model and/or thinking shared by the profiles | inherit |
| `maxConcurrency` | Most read-only children running at once (integer ≥ 1) | `6` |
| `subagentTranscripts` | Write each child's session file | `true` |
| `confirm` | Before a dispatch of each profile starts: `"ask"`, `"allow"` or `"deny"`, or one value per profile (`{ scout, reviewer, worker }`) | `"allow"` |
| `confirmWorker` | Legacy key: the `confirm` mode of `worker` only | — |
| `workerGuard` | Load the worker guard into each worker child | `true` |
| `limits` | Most turns and minutes of a child: `{ maxTurns, maxMinutes }`, shared or per profile | 50 turns; 15 min (`scout`, `reviewer`), 30 min (`worker`) |
| `guidance` | Optional overrides for the `Agent` description, prompt snippet and prompt guidelines | built-in |

```json
{
  "defaults": "anthropic/claude-sonnet-5-5",
  "agents": {
    "scout": { "model": "anthropic/claude-haiku-5-5", "thinking": "low" },
    "reviewer": { "thinking": "high" },
    "worker": { "thinking": "high" }
  },
  "maxConcurrency": 4
}
```

## Reference

- [Configuration](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-subagent/docs/configuration.md) — every `models.json` key, precedence and paths.
- [Worker safety](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-subagent/docs/worker-safety.md) — confirmation dialog and every worker guard rule.
- [Transcripts](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-subagent/docs/transcripts.md) — transcript layout, retention and turning them off.
- [Development](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-subagent/docs/development.md) — smoke test and manual TUI checklist.
- [Architecture](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-subagent/docs/architecture.md) — module map, contracts and internals.

## Requirements

- Pi Agent `>=1.8.0`.
- [`@hs1n/rpiv-web-tools`](https://github.com/hs1n/pi-monocoque/tree/main/packages/rpiv-web-tools) for
  `scout` and `reviewer` to get `web_search` and `web_fetch`.

## Troubleshooting

- **The `Agent` tool behaves differently, or another subagent tool wins**: Pi keeps the first tool
  registered under a name. At session start this package shows an error naming the fix:
  `pi remove npm:@tintinweb/pi-subagents`, then restart Pi.
- **A call returns an error about no interactive UI**: that profile's `confirm` mode is `"ask"` in a
  print, json or RPC session. Set it to `"allow"` in `models.json` for unattended runs.

## License

MIT — see [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/packages/mono-subagent/LICENSE).
