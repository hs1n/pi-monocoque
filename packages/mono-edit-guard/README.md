# @hs1n/mono-edit-guard

Blocks an `edit` or `write` call that is too large for a model to write reliably, or that has
degenerated into repeated lines. The extension adds the limits to the system prompt of
[Pi Agent](https://github.com/badlogic/pi-mono) so the model splits a large change before it
writes. It also hooks the `tool_call` event and returns a block reason that asks the model to
split the change. Thus a model that would write one huge block is steered toward small,
surgical edits.

## Install

This package is in [`hs1n/pi-monocoque`](https://github.com/hs1n/pi-monocoque), a 20-package
monorepo. Nothing is published to npm. Install the repo as a Pi source:

```sh
pi install git:github.com/hs1n/pi-monocoque
```

Restart Pi, or run `/reload` in a running session. The guard then applies to every session.

## Quick start

After the reload, ask the model for a large change. Each run starts with the limits in the
system prompt, so the model has a reason to split the change. When one `edit` replacement still
carries more than 150 lines, the call does not run. The model reads:

```
The edit guard blocked this call: one edit replacement is 225 lines, above the 150-line limit.
Split the change into smaller edit calls, each with a newText of at most 150 lines.
```

The model retries with smaller edit calls. A call with a long run of the same line gets a
different reason and also does not run, so corrupted output does not reach the file.

## What you get

- **The model knows the limits before it writes.** At the start of each run, the extension adds
  one guideline with the current limits to the system prompt. Thus the model plans small calls
  and avoids the cost of a blocked retry.
- **Large calls stop before they write.** One `edit` replacement over the line limit, or one
  `write` over its limit, is blocked before the tool runs. The file is not touched.
- **Repeated garbage stops too.** A run of identical non-blank lines, which is what a degenerated
  model output looks like, blocks the call. The default threshold is 8 lines in a row. Indentation counts, so
  nested closers such as eight `</div>` lines at different depths pass.
- **The model gets a way forward.** Each block reason names the measured size and the limit, and
  says to split the change into smaller calls. For a large new file it says to write a skeleton
  first, then fill it with smaller edits.
- **All edit shapes are covered.** The guard reads the normalized `edits[]` array, a single edit
  object, a JSON-encoded `edits` string and the legacy top-level `newText` shape.
- **The limits are yours.** The config file is read on each call. A change applies to the next
  call without `/reload`.
- **No state, no files to clean up.** The extension keeps nothing in memory and writes nothing.

## Configuration

This is optional. Create `~/.config/mono-edit-guard/config.json`. If you set `$XDG_CONFIG_HOME`,
use `$XDG_CONFIG_HOME/mono-edit-guard/config.json`:

```json
{
  "maxEditLines": 150,
  "maxWriteLines": 400,
  "maxRepeatedLines": 8
}
```

| Setting | What it does | Default |
| --- | --- | --- |
| `maxEditLines` | Maximum lines in one `edits[].newText` | `150` |
| `maxWriteLines` | Maximum lines in one `write` content | `400` |
| `maxRepeatedLines` | A run of this many identical non-blank lines blocks the call (at least `2`; a smaller value uses the default) | `8` |

Each value must be a positive integer. A missing or invalid value falls back to its default.

## License

MIT. See [LICENSE](./LICENSE).
