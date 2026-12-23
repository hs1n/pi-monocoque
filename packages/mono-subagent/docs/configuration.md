# Configuration

`mono-subagent` reads the shared `mono-pi` models file on every dispatch. This package owns the
subagent keys in it and never writes the file. You edit it by hand.

## Path

The reader tries these paths in order and uses the first file that exists:

1. `$XDG_CONFIG_HOME/mono-pi/models.json` (the variable must be set to an absolute path)
2. `~/.config/mono-pi/models.json`

A missing file, malformed JSON, or a non-object value means "inherit the parent". A malformed file
logs a warning and does not fall back to another path.

The file holds no secrets, so the package performs no permission change. Create it with the mode
you prefer, for example `chmod 600`.

## Keys

| Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `agents.scout` | `"provider/model"` or `{ model?, thinking? }` | inherit | Model and thinking for `scout` |
| `agents.reviewer` | same | inherit | Model and thinking for `reviewer` |
| `agents.worker` | same | inherit | Model and thinking for `worker` |
| `defaults` | same | inherit | Shared model and thinking for all profiles |
| `maxConcurrency` | integer `≥ 1` | `6` | Most read-only children (`scout` and `reviewer`) running at once |
| `subagentTranscripts` | boolean | `true` | Write each child's session file |
| `confirmWorker` | `"ask"` \| `"allow"` \| `"deny"` | `"ask"` | What happens before a worker starts |
| `workerGuard` | boolean | `true` | Load the worker guard into each worker child |
| `guidance` | `{ description?, promptSnippet?, promptGuidelines? }` | built-ins | Overrides for the `Agent` tool description and prompt text |

An `agents` key that is not `scout`, `reviewer` or `worker` is ignored. An unknown `confirmWorker`
value falls back to `"ask"`; an invalid `maxConcurrency` falls back to `6`.

Model, concurrency, transcript, worker and confirm keys are read on every dispatch. `guidance` is
read once when the extension registers, so restart Pi after editing it.

## Model precedence

The precedence is field by field, so a profile can set only `thinking` and keep the default model:

1. `agents.<profile>`
2. `defaults`
3. the parent session's current model and thinking level

A model key must name a model the host knows, as `"provider/model-id"` (the legacy
`"provider:model-id"` form is also read). An unknown key is an error result, never a silent
fallback.

`maxConcurrency` applies to the read-only profiles (`scout` and `reviewer`), which share one queue.
`worker` always has a limiter of 1.

## `confirmWorker`

| Value | Effect |
| --- | --- |
| `"ask"` (default) | Ask in the TUI. Without an interactive TUI (`pi -p`, json or RPC mode), a worker call returns an error that tells you to set `"allow"` |
| `"allow"` | Start without a question |
| `"deny"` | Refuse every worker call |

A `scout` or `reviewer` never asks. See [worker-safety.md](worker-safety.md) for the dialog and the guard.
