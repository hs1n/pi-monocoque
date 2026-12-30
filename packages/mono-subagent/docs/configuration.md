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

An `agents` or `confirm` key that is not `scout`, `reviewer` or `worker` is ignored. An unknown
`confirm` value, such as `"Ask"`, makes that profile ask first and prints one warning. An invalid
`maxConcurrency` falls back to `6`.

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
