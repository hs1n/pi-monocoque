# Configuration

`mono-subagent` reads the shared `mono-pi` models file on every dispatch. This package owns the
subagent keys in it and never writes the file. You edit it by hand.

## Path

The reader tries these paths in order and uses the first file that exists:

1. `$XDG_CONFIG_HOME/mono-pi/models.json` (the variable must be set to an absolute path)
2. `~/.config/mono-pi/models.json`

A missing file, malformed JSON, or a non-object value means "inherit the parent". A malformed file
or a non-object value (such as `[]`, `"x"`, `3` or `null`) logs a warning and does not fall back to
another path. It may hold a `confirm` of `"deny"` or `"ask"` that cannot be read, so while it does
not parse or is not an object, every profile asks first (and is refused when there is no UI to ask
in) rather than starting unasked. A missing file asks nothing.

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
| `confirm` | `"ask"` \| `"allow"` \| `"deny"`, or `{ scout?, reviewer?, worker? }` | `"allow"` | What happens before a dispatch of each profile starts |
| `confirmWorker` | `"ask"` \| `"allow"` \| `"deny"` | — | Legacy key: the `confirm` mode of `worker` only |
| `workerGuard` | boolean | `true` | Load the worker guard into each worker child |
| `guidance` | `{ description?, promptSnippet?, promptGuidelines? }` | built-ins | Overrides for the `Agent` tool description and prompt text |
| `limits` | `{ maxTurns?, maxMinutes?, scout?, reviewer?, worker? }` | see below | Most turns and wall time of one child |

An `agents` or `confirm` key that is not `scout`, `reviewer` or `worker` is ignored. An unknown
`confirm` value, such as `"Ask"`, makes that profile ask first and prints one warning. An invalid
`maxConcurrency` falls back to `6`, and an unknown `thinking` level is dropped. Each of the two
prints one warning.

A `models.json` that does not parse, or that is not a JSON object, may have held
`subagentTranscripts: false`. So the read is strict: every profile asks first, and transcripts are
off. You lose the debug record of those children, but no transcript is written against your choice.

## `limits`

A child stops when it reaches its turn limit or its wall-time limit. A turn is one model call. A
failed call is a turn too. The child stops when Pi would call the model after its last allowed
turn: the turn has a tool call (for each stop reason, also `stop` and `length`), or it failed and Pi
would retry it or compact and try again. A final answer on that turn is a clean finish. A call that
failed and that Pi does not retry stays an error. The wall time starts when the child gets its concurrency slot, so time in the queue
does not count.

| Profile | `maxTurns` | `maxMinutes` |
| --- | --- | --- |
| `scout` | 50 | 15 |
| `reviewer` | 50 | 15 |
| `worker` | 50 | 30 |

`limits.<profile>.maxTurns` wins over the shared `limits.maxTurns`, which wins over the default.
`maxMinutes` works the same way. `maxTurns` must be a whole number of 1 or more. `maxMinutes` must be
a number above 0 and at most 35791. A bad value prints one warning, and the next layer applies. The
warning names the value that applies: the shared value or the default. A `limits` value or a
`limits.<profile>` value that is not an object also prints one warning.

```json
{ "limits": { "maxMinutes": 10, "worker": { "maxTurns": 80, "maxMinutes": 45 } } }
```

At a limit, the runner aborts the child and waits until it stops, so the child keeps its slot until
then. The result is an error with the stop reason `limit`. It holds the reason, the usage, the
transcript path and the last text of the child, wrapped as subagent data.

Model, concurrency, transcript, worker, confirm and limit keys are read on every dispatch. `guidance` is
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

## `confirm`

`confirm` is a mode or an object with one mode per profile. Every profile defaults to `"allow"`,
so nothing asks unless you opt in.

```json
{
  "confirm": {
    "scout": "ask",
    "reviewer": "allow",
    "worker": "ask"
  }
}
```

A bare string applies to every profile: `"confirm": "deny"` refuses every dispatch.

| Value | Effect |
| --- | --- |
| `"allow"` (default) | Start without a question |
| `"ask"` | Ask in the TUI. Without an interactive TUI (`pi -p`, json or RPC mode), the call returns an error that tells you to set that profile to `"allow"` |
| `"deny"` | Refuse every call of that profile |

The mode of a profile is resolved in this order:

1. `confirm.<profile>`
2. `confirmWorker` (worker only; the legacy key from before `confirm` existed)
3. a bare string `confirm`
4. `"allow"`

See [worker-safety.md](worker-safety.md) for the dialog and the worker guard.
